import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { parseLinearCsv } = await import("../src/lib/linear-csv");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "linear_import_tests";
// Shaped like Linear's own "Export CSV": two teams, cycles, a project and sub-issues.
const CSV = await Bun.file(
	new URL("./fixtures/linear-export.csv", import.meta.url),
).text();

function clientFor(token?: string) {
	const headers = new Headers(
		token ? { cookie: `auth_session=${token}` } : undefined,
	);
	return createRouterClient(router, {
		context: { headers, ip: "198.51.100.43" },
	});
}

async function createUser(
	email: string,
	fullName: string,
	displayName: string,
) {
	const { session, user } = await auth.signUp(
		email,
		fullName,
		displayName,
		"correct-horse-battery",
	);
	return { id: user.id, client: clientFor(session.authSessionToken) };
}
type User = Awaited<ReturnType<typeof createUser>>;

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let admin: User;
let ada: User;
let plain: User;

beforeAll(async () => {
	admin = await createUser(
		"lin-admin@example.test",
		"Linear Admin",
		"linadmin",
	);
	// Matched by name: Linear's export names people, it has no emails.
	ada = await createUser(
		"ada-linear@example.test",
		"Ada Lovelace",
		"adalinear",
	);
	plain = await createUser("lin-plain@example.test", "Plain", "linplain");
	await admin.client.workspace.create({ name: "Linear import tests" });
	await addMember(WORKSPACE, ada.id, "member");
	await addMember(WORKSPACE, plain.id, "member");
});

describe("linear import: reading the export", () => {
	test("teams become projects, cycles get their days, priorities their names", () => {
		const parsed = parseLinearCsv(CSV);
		expect(parsed.projects.map((p) => [p.key, p.name])).toEqual([
			["QLN", "Quill Nebula"],
			["QLD", "Quill Docs"],
		]);
		// Both teams have a "Cycle 1" on different days, so those carry the team's key.
		// A cycle ends when the next starts, so its last day is the day before.
		expect(Object.fromEntries(parsed.cycleDates)).toEqual({
			"QLN Cycle 1": { startDate: "2026-01-05", endDate: "2026-01-18" },
			"Cycle 2": { startDate: "2026-01-19", endDate: "2026-02-01" },
			"QLD Cycle 1": { startDate: "2026-01-12", endDate: "2026-01-25" },
		});
		const one = parsed.issues.find((i) => i.key === "QLN-1");
		expect(one).toMatchObject({
			labels: ["Feature", "Frontend"],
			milestone: "Onboarding",
			estimate: 5,
			sprints: ["QLN Cycle 1"],
		});
		expect(parsed.issues.find((i) => i.key === "QLD-2")?.priority).toBe(
			"Urgent",
		);
	});

	test("says what is missing from a file that isn't a Linear export", () => {
		expect(() => parseLinearCsv("Summary,Issue key\nx,ABC-1\n")).toThrow(
			/ID, Title, Status/,
		);
	});
});

describe("linear import: preview and apply", () => {
	test("only workspace admins can import", async () => {
		await expectCode(
			plain.client.linearImport.preview({ workspaceId: WORKSPACE, csv: CSV }),
			"FORBIDDEN",
		);
	});

	test("the dry run takes the cycle dates from the export", async () => {
		const plan = await admin.client.linearImport.preview({
			workspaceId: WORKSPACE,
			csv: CSV,
		});
		expect(plan.errors).toEqual([]);
		expect(plan.totals).toMatchObject({
			projects: 2,
			workItems: 7,
			subItems: 2,
			cycles: 3,
			modules: 2,
		});
		expect(
			Object.fromEntries(plan.statuses.map((s) => [s.name, s.target])),
		).toEqual({
			"In Progress": "in_progress",
			Todo: "todo",
			Canceled: "cancelled",
			Done: "done",
			"In Review": "in_progress",
			Backlog: "backlog",
			Duplicate: "cancelled",
		});
		expect(plan.users.find((u) => u.name === "Ada Lovelace")).toMatchObject({
			userId: ada.id,
			matchedBy: "name",
		});
		expect(plan.warnings.join(" ")).toContain("1 sub-task(s)");
	});

	test("creates items with the right states, priorities, cycles and parents", async () => {
		const result = await admin.client.linearImport.apply({
			workspaceId: WORKSPACE,
			csv: CSV,
			mapping: { statuses: { "In Review": "todo" } },
		});
		expect(result.projects.map((p) => [p.id, p.workItems])).toEqual([
			["QLN", 5],
			["QLD", 2],
		]);

		const items = (await sql`
			SELECT issue.id, issue.title, issue.description, issue.type,
				issue.priority, issue.estimate, issue.dueDate, issue.parentId,
				issue.assignee, issue.createdAt, state.value AS state,
				cycle.name AS cycle, cycle.startDate, cycle.endDate, module.name AS module
			FROM issue
			JOIN state ON state.id = issue.state
			LEFT JOIN cycle ON cycle.id = issue.cycleId
			LEFT JOIN module ON module.id = issue.moduleId
			WHERE issue.projectId IN ('QLN', 'QLD')
			ORDER BY issue.id
		`) as Record<string, unknown>[];
		const by = Object.fromEntries(items.map((row) => [row.id, row]));
		const pick = (id: string) => {
			const row = by[id] as Record<string, unknown>;
			return [row.state, row.priority, row.cycle, row.parentId];
		};
		expect(pick("QLN-1")).toEqual([
			"in_progress",
			"urgent",
			"QLN Cycle 1",
			null,
		]);
		expect(pick("QLN-2")).toEqual(["todo", "medium", "Cycle 2", "QLN-1"]);
		expect(pick("QLN-3")).toEqual(["cancelled", "none", null, null]);
		expect(pick("QLN-4")).toEqual(["done", "high", "QLN Cycle 1", null]);
		// The importer moved "In Review" to Todo.
		expect(pick("QLN-5")).toEqual(["todo", "low", "Cycle 2", "QLN-4"]);
		expect(pick("QLD-1")).toEqual(["backlog", "medium", "QLD Cycle 1", null]);
		// Its parent is in another team, so it comes across top-level.
		expect(pick("QLD-2")).toEqual(["cancelled", "urgent", "QLD Cycle 1", null]);

		const one = by["QLN-1"] as Record<string, unknown>;
		expect(one).toMatchObject({
			type: "task",
			estimate: 5,
			assignee: ada.id,
			module: "Onboarding",
			startDate: "2026-01-05",
			endDate: "2026-01-18",
			createdAt: Date.parse("2025-12-20T10:00:00.000Z"),
		});
		// The Markdown description comes across as it is, with Linear's details below.
		expect(one.description).toStartWith(
			"Make the first run **delightful**.\n\n- Welcome screen\n- Sample project, with a comma\n\n---\nImported from Linear: QLN-1",
		);
		expect(one.description).toContain("Linear status: In Progress");
		expect(one.description).toContain("Linear project milestone: Beta");
		expect(by["QLN-4"]).toMatchObject({ type: "bug", dueDate: "2026-01-10" });
		expect(String(by["QLN-3"]?.description)).toContain("Archived in Linear");

		const labels = (await sql`
			SELECT label.name FROM issue_label
			JOIN label ON label.id = issue_label.labelId
			WHERE issue_label.issueId = 'QLN-1' ORDER BY label.name
		`) as { name: string }[];
		expect(labels.map((l) => l.name)).toEqual(["Feature", "Frontend"]);

		const [record] = (await sql`
			SELECT source, sourceKey FROM import_record WHERE projectId = 'QLN'
		`) as { source: string; sourceKey: string }[];
		expect(record).toEqual({ source: "linear", sourceKey: "QLN" });
	});

	test("a cycle switched off stays off", async () => {
		const plan = await admin.client.linearImport.preview({
			workspaceId: WORKSPACE,
			csv: CSV,
			mapping: {
				projects: {
					QLN: { include: true, id: "QLNB" },
					QLD: { include: false },
				},
				sprints: {
					"Cycle 2": { startDate: "2026-01-19", endDate: "2026-02-01" },
				},
			},
		});
		// QLN was imported by the test before, so it can't come in again.
		expect(plan.errors.join(" ")).toContain("already imported");
		expect(plan.totals.cycles).toBe(1);
		expect(plan.warnings.join(" ")).toContain("1 sprint(s) have no dates");
	});
});
