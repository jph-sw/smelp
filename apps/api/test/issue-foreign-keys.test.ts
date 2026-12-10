import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRouterClient, type RouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB, databasePath } = await import("@smelp/db");
const { Migrator } = await import("@smelp/migrate");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const MIGRATION = "1796239398010_issue_foreign_keys.sql";
const SEARCH_MIGRATION = "1796259005199_issue_search.sql";
const TRASH_MIGRATION = "1796328195105_issue_trash.sql";
const RESOLUTION_MIGRATION = "1796937574554_issue_resolution.sql";
const WORKSPACE = "issue_fk_tests";
const PROJECT = "IFK";
const OTHER_PROJECT = "IFO";

let userId: string;
let client: RouterClient<typeof router>;
const states: Record<string, { id: string; isDefault: boolean }[]> = {};

const defaultState = (projectId: string) => {
	const state = states[projectId]?.find((s) => s.isDefault);
	if (!state) throw new Error(`No default state in ${projectId}`);
	return state.id;
};
const otherState = (projectId: string) => {
	const state = states[projectId]?.find((s) => !s.isDefault);
	if (!state) throw new Error(`No other state in ${projectId}`);
	return state.id;
};

const createItem = (title: string, extra: Record<string, unknown> = {}) =>
	client.issue.create({
		title,
		description: "",
		state: otherState(PROJECT),
		workspaceId: WORKSPACE,
		projectId: PROJECT,
		...extra,
	});

const settle = async (query: PromiseLike<unknown>) => {
	await query;
};

const findItem = async (id: string) =>
	(await sql`SELECT * FROM issue WHERE id = ${id}`)[0] as {
		state: string;
		parentId: string | null;
		assignee: string | null;
		title: string;
	};

// Writes the way data written before the constraints existed could look.
function writeUnchecked(statement: string, ...params: string[]) {
	const db = new Database(databasePath());
	try {
		db.query(statement).run(...params);
	} finally {
		db.close();
	}
}

async function runMigrationAgain() {
	const folder = mkdtempSync(path.join(tmpdir(), "smelp-issue-fk-"));
	try {
		const text = readFileSync(
			path.join(import.meta.dir, "../../../migrations", MIGRATION),
			"utf8",
		);
		// setup.ts already ran it, and the migrator skips a name it has seen.
		writeFileSync(
			path.join(folder, `1_again_${crypto.randomUUID()}_${MIGRATION}`),
			text,
		);
		// Rebuilding issue drops its search triggers, so the search index is built
		// again after it, as a migration that rebuilds issue today would have to.
		writeFileSync(
			path.join(folder, `2_again_${crypto.randomUUID()}_${SEARCH_MIGRATION}`),
			`DROP TABLE issue_search; DROP TABLE issue_search_row;
			DROP TRIGGER issue_search_comment_insert;
			DROP TRIGGER issue_search_comment_update;
			DROP TRIGGER issue_search_comment_delete;
			${readFileSync(path.join(import.meta.dir, "../../../migrations", SEARCH_MIGRATION), "utf8")}`,
		);
		// The rebuild also drops the columns later migrations added to issue.
		writeFileSync(
			path.join(folder, `3_again_${crypto.randomUUID()}_${TRASH_MIGRATION}`),
			readFileSync(
				path.join(import.meta.dir, "../../../migrations", TRASH_MIGRATION),
				"utf8",
			),
		);
		writeFileSync(
			path.join(
				folder,
				`4_again_${crypto.randomUUID()}_${RESOLUTION_MIGRATION}`,
			),
			readFileSync(
				path.join(import.meta.dir, "../../../migrations", RESOLUTION_MIGRATION),
				"utf8",
			),
		);
		await new Migrator(folder).up();
	} finally {
		rmSync(folder, { recursive: true });
	}
}

beforeAll(async () => {
	const { session, user } = await auth.signUp(
		"issue-fk@example.test",
		"Issue FK",
		"issue-fk",
		"correct-horse-battery",
	);
	userId = user.id;
	client = createRouterClient(router, {
		context: {
			headers: new Headers({
				cookie: `auth_session=${session.authSessionToken}`,
			}),
			ip: "198.51.100.12",
		},
	});
	await client.workspace.create({ name: "Issue FK tests" });
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		states[id] = (await client.states.find({ projectId: id })).map((s) => ({
			id: s.id,
			isDefault: Boolean(s.isDefault),
		}));
	}
});

describe("work item references", () => {
	test("an item can't point at a state, parent or person that doesn't exist", async () => {
		const item = await createItem("Real item");
		const missing = crypto.randomUUID();

		await expect(
			settle(sql`UPDATE issue SET state = ${missing} WHERE id = ${item.id}`),
		).rejects.toThrow(/FOREIGN KEY/);
		await expect(
			settle(sql`UPDATE issue SET parentId = ${missing} WHERE id = ${item.id}`),
		).rejects.toThrow(/FOREIGN KEY/);
		await expect(
			settle(sql`UPDATE issue SET assignee = ${missing} WHERE id = ${item.id}`),
		).rejects.toThrow(/FOREIGN KEY/);
		await expect(
			settle(
				sql`INSERT INTO issue ${sql({
					id: `${PROJECT}-999`,
					state: missing,
					title: "No state",
					description: "",
					type: "task",
					workspaceId: WORKSPACE,
					projectId: PROJECT,
					createdAt: Date.now(),
					updatedAt: Date.now(),
				})}`,
			),
		).rejects.toThrow(/FOREIGN KEY/);
	});

	test("deleting a parent leaves its sub-items at the top level", async () => {
		const parent = await createItem("Parent");
		const child = await createItem("Child", { parentId: parent.id });

		await sql`DELETE FROM issue WHERE id = ${parent.id}`;

		expect((await findItem(child.id)).parentId).toBeNull();
	});

	test("a state with items in it can't be deleted out from under them", async () => {
		const item = await createItem("Holds its state");
		await expect(
			settle(sql`DELETE FROM state WHERE id = ${otherState(PROJECT)}`),
		).rejects.toThrow(/FOREIGN KEY/);
		expect((await findItem(item.id)).state).toBe(otherState(PROJECT));
	});
});

describe("the migration for items with broken references", () => {
	test("repairs them and keeps everything else", async () => {
		const keep = await createItem("Untouched", { assignee: userId });
		await client.comments.create({ issueId: keep.id, body: "Still here" });
		const parent = await createItem("Parent of a kept child");
		const child = await createItem("Kept child", { parentId: parent.id });
		const lostState = await createItem("Lost its state");
		const foreignState = await createItem("State from another project");
		const lostParent = await createItem("Lost its parent");
		const lostAssignee = await createItem("Lost its assignee");

		writeUnchecked(
			"UPDATE issue SET state = ? WHERE id = ?",
			crypto.randomUUID(),
			lostState.id,
		);
		writeUnchecked(
			"UPDATE issue SET state = ? WHERE id = ?",
			otherState(OTHER_PROJECT),
			foreignState.id,
		);
		writeUnchecked(
			"UPDATE issue SET parentId = ? WHERE id = ?",
			crypto.randomUUID(),
			lostParent.id,
		);
		writeUnchecked(
			"UPDATE issue SET assignee = ? WHERE id = ?",
			crypto.randomUUID(),
			lostAssignee.id,
		);

		await runMigrationAgain();

		expect((await findItem(lostState.id)).state).toBe(defaultState(PROJECT));
		expect((await findItem(foreignState.id)).state).toBe(defaultState(PROJECT));
		expect((await findItem(lostParent.id)).parentId).toBeNull();
		expect((await findItem(lostAssignee.id)).assignee).toBeNull();

		const kept = await findItem(keep.id);
		expect(kept.state).toBe(otherState(PROJECT));
		expect(kept.assignee).toBe(userId);
		expect((await findItem(child.id)).parentId).toBe(parent.id);
		const comments = (await client.comments.find({ issueId: keep.id })).items;
		expect(comments.map((c) => c.body)).toEqual(["Still here"]);

		expect(
			((await sql`PRAGMA foreign_key_check(issue)`) as unknown[]).length,
		).toBe(0);
		const indexes = (await sql`
			SELECT name FROM sqlite_master
			WHERE type = 'index' AND tbl_name = 'issue' AND sql IS NOT NULL
			ORDER BY name
		`) as { name: string }[];
		expect(indexes.map((i) => i.name)).toEqual([
			"issue_assignee",
			"issue_cycleId",
			"issue_deletedAt",
			"issue_moduleId",
			"issue_parentId",
			"issue_project_rank",
			"issue_project_state",
			"issue_resolution",
			"issue_trash",
			"issue_workspace_assignee",
		]);
	});

	test("gives a project with no states a Backlog for its items", async () => {
		const EMPTY = "IFE";
		await client.project.create({
			id: EMPTY,
			name: "Empty",
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const [first] = await client.states.find({ projectId: EMPTY });
		const item = await createItem("Project lost every state", {
			projectId: EMPTY,
			state: first?.id,
		});
		writeUnchecked("DELETE FROM state WHERE projectId = ?", EMPTY);

		await runMigrationAgain();

		const [backlog, ...more] = (await sql`
			SELECT * FROM state WHERE projectId = ${EMPTY}
		`) as { id: string; name: string; isDefault: number }[];
		expect(more).toEqual([]);
		expect(backlog?.name).toBe("Backlog");
		expect(backlog?.isDefault).toBe(1);
		expect((await findItem(item.id)).state).toBe(backlog?.id ?? "");
	});
});
