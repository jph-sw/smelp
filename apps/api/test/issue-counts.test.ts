import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "issue_count_tests";
const PROJECT = "ICNT";
const PRIVATE_PROJECT = "ICNP";
const TODAY = "2026-12-06";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`icnt-${name}-${userCount}@example.test`,
		`icnt-${name}`,
		`icnt-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.61" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let owner: User;
let teammate: User;

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

async function createIssue(
	projectId: string,
	title: string,
	extra: { type?: "bug" | "task"; priority?: "high"; assignee?: string } = {},
) {
	const [state] = await owner.client.states.find({ projectId });
	if (!state) throw new Error(`${projectId} has no states`);
	return owner.client.issue.create({
		title,
		description: "",
		state: state.id,
		workspaceId: WORKSPACE,
		projectId,
		assignee: null,
		...extra,
	});
}

const count = (
	user: User,
	query: string,
	groupBy?: (
		| "assignee"
		| "label"
		| "state"
		| "priority"
		| "project"
		| "cycle"
		| "type"
		| "module"
	)[],
) =>
	user.client.issues.count({
		workspaceId: WORKSPACE,
		query,
		groupBy,
		today: TODAY,
	});

let labelled: { id: string };

beforeAll(async () => {
	admin = await createUser("admin");
	owner = await createUser("owner");
	teammate = await createUser("teammate");

	await admin.client.workspace.create({ name: "Issue count tests" });
	for (const [id, access] of [
		[PROJECT, "public"],
		[PRIVATE_PROJECT, "private"],
	] as const) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access,
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	for (const user of [owner, teammate]) {
		await addMember(WORKSPACE, user.id, "member");
		await addMember(PROJECT, user.id, "member");
	}
	await addMember(PRIVATE_PROJECT, owner.id, "member");

	// 55 bugs the teammate can read, past the search's 50.
	for (let i = 0; i < 55; i += 1) {
		await createIssue(PROJECT, `Icount bug ${i}`, {
			type: "bug",
			...(i < 5 ? { assignee: teammate.id, priority: "high" as const } : {}),
		});
	}
	await createIssue(PROJECT, "Icount task", { type: "task" });
	await createIssue(PRIVATE_PROJECT, "Icount hidden bug", { type: "bug" });

	labelled = await createIssue(PROJECT, "Icount labelled", { type: "task" });
	const front = await admin.client.labels.create({
		projectId: PROJECT,
		name: "Front end",
		color: "#112233",
	});
	const back = await admin.client.labels.create({
		projectId: PROJECT,
		name: "Back end",
		color: "#445566",
	});
	await owner.client.issue.setLabels({
		id: labelled.id,
		labelIds: [front.id, back.id],
	});
});

describe("issues.count", () => {
	test("counts every match, past the search's 50", async () => {
		const query = `type:bug project:${PROJECT}`;
		const search = await teammate.client.issues.search({
			workspaceId: WORKSPACE,
			query,
		});
		expect(search).toHaveLength(50);
		expect(await count(teammate, query)).toEqual({
			total: 55,
			groupBy: [],
			rows: [],
		});
	});

	test("leaves out items in projects the viewer can't read", async () => {
		expect((await count(owner, "type:bug")).total).toBe(56);
		expect((await count(teammate, "type:bug")).total).toBe(55);
		const byProject = await count(owner, "type:bug", ["project"]);
		expect(
			byProject.rows.map((row) => [row.values[0]?.filter, row.count]),
		).toEqual([
			[`project:${PROJECT}`, 55],
			[`project:${PRIVATE_PROJECT}`, 1],
		]);
		const theirs = await count(teammate, "type:bug", ["project"]);
		expect(theirs.rows).toHaveLength(1);
	});

	test("groups by assignee with a filter that finds the same items", async () => {
		const query = `type:bug project:${PROJECT}`;
		const counts = await count(teammate, query, ["assignee"]);
		expect(counts.rows).toEqual([
			{
				count: 50,
				values: [
					{
						key: null,
						label: "Unassigned",
						color: null,
						filter: "assignee:none",
					},
				],
			},
			{
				count: 5,
				values: [
					{
						key: teammate.id,
						label: "icnt-teammate-3",
						color: null,
						filter: 'assignee:"icnt-teammate-3"',
					},
				],
			},
		]);
		for (const row of counts.rows) {
			const drilled = await count(
				teammate,
				`${query} ${row.values[0]?.filter}`,
			);
			expect(drilled.total).toBe(row.count);
		}
	});

	test("an item counts under each of its labels, and once in the total", async () => {
		const counts = await count(owner, `project:${PROJECT} type:task`, [
			"label",
		]);
		expect(counts.total).toBe(2);
		expect(
			counts.rows.map((row) => [
				row.values[0]?.label,
				row.values[0]?.filter,
				row.values[0]?.color,
				row.count,
			]),
		).toEqual([
			["Back end", 'label:"Back end"', "#445566", 1],
			["Front end", 'label:"Front end"', "#112233", 1],
			["No label", null, null, 1],
		]);
	});

	test("counts by two fields, with priority in its own order", async () => {
		const counts = await count(teammate, `project:${PROJECT} type:bug`, [
			"priority",
			"state",
		]);
		expect(
			counts.rows.map((row) => [
				row.values[0]?.filter,
				row.values[1]?.filter,
				row.count,
			]),
		).toEqual([
			["priority:high", 'state:"Backlog"', 5],
			["priority:none", 'state:"Backlog"', 50],
		]);
	});

	test("states of the same name in different projects count together", async () => {
		const counts = await count(owner, "type:bug", ["state"]);
		expect(counts.rows).toHaveLength(1);
		expect(counts.rows[0]?.count).toBe(56);
	});

	test("refuses a query with an unknown name, and the same field twice", async () => {
		await expect(count(owner, "label:nope")).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
		await expect(
			count(owner, "type:bug", ["state", "state"]),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	test("a query with nothing to search counts nothing", async () => {
		expect((await count(owner, "a")).total).toBe(0);
	});
});

describe("chart gadgets", () => {
	test("count, breakdown and two-way table run as the viewer", async () => {
		const dashboard = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Charts",
		});
		await owner.client.dashboards.update({ id: dashboard.id, shared: true });
		const source = { query: "type:bug", savedSearchId: null };
		const countGadget = await owner.client.dashboards.gadgets.add({
			dashboardId: dashboard.id,
			type: "count",
			title: "Bugs",
			config: { ...source, compare: true },
		});
		const breakdown = await owner.client.dashboards.gadgets.add({
			dashboardId: dashboard.id,
			type: "breakdown",
			title: "By project",
			config: { ...source, groupBy: "project", chart: "donut" },
		});
		const table = await owner.client.dashboards.gadgets.add({
			dashboardId: dashboard.id,
			type: "twoWayTable",
			title: "Table",
			config: { ...source, rows: "assignee", columns: "priority" },
		});

		const run = (user: User, id: string) =>
			user.client.dashboards.gadgets.run({ id, today: TODAY });

		const ownCount = await run(owner, countGadget.id);
		const theirCount = await run(teammate, countGadget.id);
		if (ownCount.type !== "count" || theirCount.type !== "count") {
			throw new Error("Expected counts");
		}
		expect(ownCount.data).toMatchObject({ total: 56, weekStart: "2026-11-30" });
		expect(theirCount.data.total).toBe(55);
		// Every item here was created today, inside the last 7 days.
		expect(theirCount.data.createdThisWeek).toBe(55);

		const theirBreakdown = await run(teammate, breakdown.id);
		if (theirBreakdown.type !== "breakdown")
			throw new Error("Expected breakdown");
		expect(
			theirBreakdown.data.segments.map((s) => [s.filter, s.count]),
		).toEqual([[`project:${PROJECT}`, 55]]);

		const theirTable = await run(teammate, table.id);
		if (theirTable.type !== "twoWayTable") throw new Error("Expected table");
		expect(
			theirTable.data.cells.map((c) => [c.row.label, c.column.label, c.count]),
		).toEqual([
			["icnt-teammate-3", "high", 5],
			["Unassigned", "none", 50],
		]);

		await expect(
			owner.client.dashboards.gadgets.add({
				dashboardId: dashboard.id,
				type: "twoWayTable",
				title: "Same twice",
				config: { ...source, rows: "state", columns: "state" },
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await owner.client.dashboards.delete({ id: dashboard.id });
	});
});
