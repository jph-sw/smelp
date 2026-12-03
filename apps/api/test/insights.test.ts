import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");
const { percentile, throughputOf } = await import("../src/routes/insights");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "insight_tests";
const FLOW = "INF";
const LOAD = "INL";
const PRIVATE = "INP";
const DAY = 24 * 60 * 60 * 1000;

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`ins-${name}-${userCount}@example.test`,
		name,
		`ins-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.11" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
let outsider: User;
// State ids by name per project: Backlog, Todo, In Progress, Done.
const states: Record<string, Record<string, string>> = {};

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	outsider = await createUser("outsider");
	await admin.client.workspace.create({ name: "Insight tests" });
	for (const [id, access] of [
		[FLOW, "public"],
		[LOAD, "public"],
		[PRIVATE, "private"],
	] as const) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access,
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const found = await admin.client.states.find({ projectId: id });
		states[id] = Object.fromEntries(found.map((s) => [s.name, s.id]));
	}
	for (const user of [member, outsider]) {
		await sql`INSERT INTO auth_space_member ${sql({
			id: crypto.randomUUID(),
			spaceId: WORKSPACE,
			userId: user.id,
			role: "member",
			createdAt: Date.now(),
		})}`;
	}
	for (const spaceId of [FLOW, LOAD]) {
		await sql`INSERT INTO auth_space_member ${sql({
			id: crypto.randomUUID(),
			spaceId,
			userId: member.id,
			role: "member",
			createdAt: Date.now(),
		})}`;
	}
});

type Seed = {
	title: string;
	createdAt: number;
	type?: "task" | "epic";
	// Each move is [state id, time]; the item ends in the last one.
	moves: [string, number][];
};

// An item with exactly the history given, starting in Backlog.
async function seed(projectId: string, item: Seed) {
	const issue = await admin.client.issue.create({
		title: item.title,
		description: "",
		state: states[projectId]?.Backlog ?? "",
		workspaceId: WORKSPACE,
		projectId,
		type: item.type ?? "task",
	});
	await eventBus.drain();
	await sql`DELETE FROM activity_logs WHERE entityId = ${issue.id}`;
	let state = states[projectId]?.Backlog as string;
	for (const [next, createdAt] of item.moves) {
		await sql`INSERT INTO activity_logs ${sql({
			id: crypto.randomUUID(),
			workspaceId: WORKSPACE,
			entityType: "issue",
			entityId: issue.id,
			action: "status_changed",
			actorId: admin.id,
			field: "status",
			oldValue: state,
			newValue: next,
			metadata: JSON.stringify({ field: "status" }),
			createdAt,
		})}`;
		state = next;
	}
	await sql`
		UPDATE issue SET state = ${state}, createdAt = ${item.createdAt}
		WHERE id = ${issue.id}
	`;
	return issue;
}

describe("project insights", () => {
	test("cycle and lead times come from the status logs, by state group", async () => {
		const s = states[FLOW] as Record<string, string>;
		const t0 = Date.now() - 20 * DAY;
		const at = (days: number) => t0 + days * DAY;

		// Cycle 2 days, lead 3.
		await seed(FLOW, {
			title: "Straight",
			createdAt: t0,
			moves: [
				[s["In Progress"] as string, at(1)],
				[s.Done as string, at(3)],
			],
		});
		// Started, stepped back and started again: cycle time counts from the
		// first start. Cycle 6, lead 8.
		await seed(FLOW, {
			title: "Restarted",
			createdAt: t0,
			moves: [
				[s["In Progress"] as string, at(2)],
				[s.Todo as string, at(3)],
				[s["In Progress"] as string, at(4)],
				[s.Done as string, at(8)],
			],
		});
		// Never started: lead 1, no cycle time.
		await seed(FLOW, {
			title: "Skipped",
			createdAt: t0,
			moves: [[s.Done as string, at(1)]],
		});
		// Done, then reopened: not done.
		await seed(FLOW, {
			title: "Reopened",
			createdAt: t0,
			moves: [
				[s["In Progress"] as string, at(1)],
				[s.Done as string, at(2)],
				[s["In Progress"] as string, at(3)],
			],
		});
		// Done 70 days ago, before a 30-day period.
		await seed(FLOW, {
			title: "Old",
			createdAt: t0 - 60 * DAY,
			moves: [[s.Done as string, t0 - 50 * DAY]],
		});
		// Epics are left out.
		await seed(FLOW, {
			title: "Epic",
			type: "epic",
			createdAt: t0,
			moves: [[s.Done as string, at(10)]],
		});
		// Done in a completed state that was deleted later. Cycle 4, lead 5.
		const shipped = await admin.client.state.create({
			projectId: FLOW,
			name: "Shipped",
			color: "#00aa00",
			group: "completed",
		});
		await seed(FLOW, {
			title: "Shipped",
			createdAt: t0,
			moves: [
				[s["In Progress"] as string, at(1)],
				[shipped.id, at(5)],
			],
		});
		await admin.client.state.delete({
			id: shipped.id,
			moveToStateId: s.Done as string,
		});
		await eventBus.drain();

		const insights = await member.client.insights.find({
			projectId: FLOW,
			days: 30,
		});
		// Cycle times 2, 4, 6 days; lead times 1, 3, 5, 8 days.
		expect(insights.cycleTime).toEqual({
			count: 3,
			median: 4 * DAY,
			p85: (54 * DAY) / 10,
		});
		expect(insights.leadTime).toEqual({
			count: 4,
			median: 4 * DAY,
			p85: (665 * DAY) / 100,
		});
		expect(insights.throughput.reduce((sum, week) => sum + week.items, 0)).toBe(
			4,
		);

		// A longer period takes in the item done 70 days ago.
		const longer = await member.client.insights.find({
			projectId: FLOW,
			days: 90,
		});
		expect(longer.leadTime.count).toBe(5);
	});

	test("lists blocked open items and open work per assignee", async () => {
		const s = states[LOAD] as Record<string, string>;
		const create = (
			title: string,
			state: string,
			assignee: string | null,
			estimate?: number,
		) =>
			admin.client.issue.create({
				title,
				description: "",
				state: s[state] as string,
				workspaceId: WORKSPACE,
				projectId: LOAD,
				assignee,
				estimate,
			});
		const blocked = await create("Waiting", "Todo", member.id, 3);
		const busy = await create("Busy", "In Progress", member.id, 2);
		const blocker = await create("Blocker", "Backlog", null);
		const finished = await create("Finished", "Done", admin.id, 5);
		await admin.client.issueRelations.add({
			issueId: blocker.id,
			relatedId: blocked.id,
			kind: "blocks",
		});
		// A done blocker no longer blocks.
		await admin.client.issueRelations.add({
			issueId: finished.id,
			relatedId: busy.id,
			kind: "blocks",
		});

		const insights = await member.client.insights.find({ projectId: LOAD });
		expect(insights.days).toBe(90);
		expect(insights.blocked).toEqual([
			{
				id: blocked.id,
				title: "Waiting",
				createdAt: blocked.createdAt,
				blockedSince: expect.any(Number),
			},
		]);
		expect(insights.workload).toEqual([
			{
				assignee: { id: member.id, name: expect.any(String) },
				items: 2,
				points: 5,
			},
			{ assignee: null, items: 1, points: 0 },
		]);
	});

	test("a private project's insights look missing to people who can't read it", async () => {
		expect(
			outsider.client.insights.find({ projectId: PRIVATE }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(
			(await admin.client.insights.find({ projectId: PRIVATE })).cycleTime,
		).toEqual({ count: 0, median: null, p85: null });
	});

	test("percentiles interpolate and weeks start on Monday", () => {
		expect(percentile([], 0.5)).toBeNull();
		expect(percentile([7], 0.85)).toBe(7);
		expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
		const monday = Date.parse("2026-11-30T00:00:00Z");
		expect(
			throughputOf(
				[monday + DAY, monday - 1],
				monday - 3 * DAY,
				monday + 2 * DAY,
			),
		).toEqual([
			{ week: "2026-11-23", items: 1 },
			{ week: "2026-11-30", items: 1 },
		]);
	});
});
