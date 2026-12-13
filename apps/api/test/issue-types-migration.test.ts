import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Runs the migrations on a database of its own, so the shared test database
// and the connection settings other files leave on it don't matter here.

const MIGRATION = "1797178662456_issue_types.sql";
const folder = path.join(import.meta.dir, "../../../migrations");
const files = readdirSync(folder)
	.filter((file) => /^\d+_.*\.sql$/.test(file))
	.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
const before = files.filter(
	(file) => parseInt(file, 10) < parseInt(MIGRATION, 10),
);

const directory = mkdtempSync(path.join(tmpdir(), "smelp-issue-types-"));
const db = new Database(path.join(directory, "test.sqlite"));

const apply = (file: string) => {
	db.run("PRAGMA foreign_keys = OFF");
	db.run("BEGIN");
	db.run(readFileSync(path.join(folder, file), "utf8"));
	db.run("COMMIT");
};

// A row with every required column filled in, then the given values.
function insert(table: string, values: Record<string, string | number | null>) {
	const columns = db.query(`PRAGMA table_info(${table})`).all() as {
		name: string;
		type: string;
		notnull: number;
		dflt_value: unknown;
	}[];
	const row: Record<string, string | number | null> = {};
	for (const column of columns) {
		if (column.notnull && column.dflt_value === null) {
			row[column.name] = /INT|REAL/i.test(column.type) ? 0 : "x";
		}
	}
	Object.assign(row, values);
	const names = Object.keys(row);
	db.query(
		`INSERT INTO ${table} (${names.map((name) => `"${name}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
	).run(...Object.values(row));
}

const typeOf = (id: string) =>
	(db.query("SELECT type FROM issue WHERE id = ?").get(id) as { type: string })
		.type;

beforeAll(() => {
	for (const file of before) apply(file);

	insert("workspace", { id: "ws", name: "Workspace" });
	for (const project of ["AAA", "BBB"]) {
		insert("project", {
			id: project,
			name: project,
			workspaceId: "ws",
			access: "public",
		});
		insert("state", {
			id: `${project}-todo`,
			projectId: project,
			name: "Todo",
		});
	}
	const item = (id: string, type: string, projectId = "AAA") =>
		insert("issue", {
			id,
			type,
			projectId,
			workspaceId: "ws",
			state: `${projectId}-todo`,
			title: id,
			description: "",
		});
	item("AAA-1", "task");
	item("AAA-2", "bug");
	item("AAA-3", "story");
	item("AAA-4", "epic");
	item("AAA-5", "incident");
	item("BBB-1", "bug", "BBB");
	insert("issue_template", {
		id: "tpl",
		projectId: "AAA",
		name: "Bug report",
		type: "bug",
	});
	insert("activity_logs", {
		id: "log",
		workspaceId: "ws",
		entityType: "issue",
		entityId: "AAA-2",
		action: "issue.updated",
		field: "type",
		oldValue: "task",
		newValue: "bug",
	});

	apply(MIGRATION);
	db.run("PRAGMA foreign_keys = ON");
});

afterAll(() => {
	db.close();
	rmSync(directory, { recursive: true, force: true });
});

describe("the issue_types migration", () => {
	test("gives every project Task, Bug, Story and Epic", () => {
		const types = db
			.query(
				"SELECT projectId, name, kind, icon, color FROM issue_type ORDER BY projectId, position",
			)
			.all();
		const expected = [
			{
				name: "Task",
				kind: "standard",
				icon: "CheckmarkSquare02Icon",
				color: "sky",
			},
			{ name: "Bug", kind: "bug", icon: "Bug02Icon", color: "red" },
			{
				name: "Story",
				kind: "standard",
				icon: "Bookmark02Icon",
				color: "emerald",
			},
			{ name: "Epic", kind: "epic", icon: "FlashIcon", color: "violet" },
		];
		expect(types).toEqual(
			["AAA", "BBB"].flatMap((projectId) =>
				expected.map((type) => ({ projectId, ...type })),
			),
		);
	});

	test("names each item's type the way its project's type does", () => {
		expect(["AAA-1", "AAA-2", "AAA-3", "AAA-4", "BBB-1"].map(typeOf)).toEqual([
			"Task",
			"Bug",
			"Story",
			"Epic",
			"Bug",
		]);
	});

	test("makes an item of a type that never existed a task", () => {
		expect(typeOf("AAA-5")).toBe("Task");
	});

	test("carries templates and type history over", () => {
		expect(
			db.query("SELECT type FROM issue_template WHERE id = 'tpl'").get(),
		).toEqual({ type: "Bug" });
		expect(
			db
				.query("SELECT oldValue, newValue FROM activity_logs WHERE id = 'log'")
				.get(),
		).toEqual({ oldValue: "Task", newValue: "Bug" });
	});

	test("leaves no broken foreign key in the tables it touches", () => {
		for (const table of ["issue", "issue_template", "issue_type"]) {
			expect(db.query(`PRAGMA foreign_key_check(${table})`).all()).toEqual([]);
		}
	});

	test("keeps the triggers the rebuilt issue table had", () => {
		const triggers = db
			.query(
				"SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'issue' ORDER BY name",
			)
			.all()
			.map((row) => (row as { name: string }).name);
		expect(triggers).toEqual([
			"issue_resolution_close",
			"issue_resolution_insert",
			"issue_resolution_insert_open",
			"issue_resolution_reopen",
			"issue_search_delete",
			"issue_search_insert",
			"issue_search_update",
		]);
	});

	test("keeps the indexes the rebuilt tables had", () => {
		const indexes = (table: string) =>
			db
				.query(
					"SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name",
				)
				.all(table)
				.map((row) => (row as { name: string }).name);
		expect(indexes("issue")).toEqual([
			"issue_assignee",
			"issue_cycleId",
			"issue_deletedAt",
			"issue_dueDate",
			"issue_moduleId",
			"issue_parentId",
			"issue_project_rank",
			"issue_project_state",
			"issue_project_type",
			"issue_resolution",
			"issue_trash",
			"issue_workspace_assignee",
		]);
		expect(indexes("issue_template")).toEqual([
			"issue_template_project_name",
			"issue_template_project_type",
		]);
	});

	test("renaming a type renames it on its project's items and templates", () => {
		db.run(
			"UPDATE issue_type SET name = 'Defect' WHERE projectId = 'AAA' AND name = 'Bug'",
		);
		expect(typeOf("AAA-2")).toBe("Defect");
		expect(typeOf("BBB-1")).toBe("Bug");
		expect(
			db.query("SELECT type FROM issue_template WHERE id = 'tpl'").get(),
		).toEqual({ type: "Defect" });
		db.run(
			"UPDATE issue_type SET name = 'Bug' WHERE projectId = 'AAA' AND name = 'Defect'",
		);
	});

	test("refuses a type the project lacks, and deleting a type in use", () => {
		expect(() =>
			db.run("UPDATE issue SET type = 'Incident' WHERE id = 'AAA-1'"),
		).toThrow(/FOREIGN KEY/);
		expect(() =>
			db.run(
				"DELETE FROM issue_type WHERE projectId = 'AAA' AND name = 'Task'",
			),
		).toThrow(/FOREIGN KEY/);
	});

	test("still lets a project be deleted with its items and types", () => {
		db.run("DELETE FROM project WHERE id = 'BBB'");
		expect(
			db
				.query("SELECT COUNT(*) AS n FROM issue_type WHERE projectId = 'BBB'")
				.get(),
		).toEqual({ n: 0 });
		expect(
			db.query("SELECT COUNT(*) AS n FROM issue WHERE projectId = 'BBB'").get(),
		).toEqual({
			n: 0,
		});
	});
});
