import {
	afterEach,
	beforeAll,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");
const { countsBy } = await import("../src/lib/flow");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "dashtrend_tests";
const PROJECT = "DTRA";
const OTHER_PROJECT = "DTRB";
const PRIVATE_PROJECT = "DTRP";
const DAY = 24 * 60 * 60 * 1000;
// Every date-based check runs with the clock stopped here.
const NOW = Date.parse("2026-11-20T12:00:00Z");
const day = (offset: number) =>
	new Date(NOW + offset * DAY).toISOString().slice(0, 10);

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`dtr-${name}-${userCount}@example.test`,
		`dtr-${name}`,
		`dtr-${name}-${userCount}`,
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

let owner: User;
let teammate: User;
let guest: User;
// State ids by name per project: Backlog, Todo, In Progress, Done.
const states: Record<string, Record<string, string>> = {};

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

// An item with exactly the history given, starting in Backlog.
async function seed(
	projectId: string,
	title: string,
	createdAt: number,
	moves: [string, number][],
) {
	const backlog = states[projectId]?.Backlog as string;
	const issue = await owner.client.issue.create({
		title,
		description: "",
		state: backlog,
		workspaceId: WORKSPACE,
		projectId,
	});
	await eventBus.drain();
	await sql`DELETE FROM activity_logs WHERE entityId = ${issue.id}`;
	let state = backlog;
	for (const [next, at] of moves) {
		await sql`INSERT INTO activity_logs ${sql({
			id: crypto.randomUUID(),
			workspaceId: WORKSPACE,
			entityType: "issue",
			entityId: issue.id,
			action: "status_changed",
			actorId: owner.id,
			field: "status",
			oldValue: state,
			newValue: next,
			metadata: JSON.stringify({ field: "status" }),
			createdAt: at,
		})}`;
		state = next;
	}
	await sql`
		UPDATE issue SET state = ${state}, createdAt = ${createdAt}
		WHERE id = ${issue.id}
	`;
	return issue;
}

let dashboardId: string;
async function gadget(type: string, config: Record<string, unknown>) {
	return owner.client.dashboards.gadgets.add({
		dashboardId,
		// The registry's names are a union; the tests pick them by string.
		type: type as "workItems",
		title: type,
		config: config as never,
	});
}

async function run(user: User, gadgetId: string) {
	return (await user.client.dashboards.gadgets.run({ id: gadgetId }))
		.data as Record<string, unknown> & { available?: boolean };
}

beforeAll(async () => {
	owner = await createUser("owner");
	teammate = await createUser("teammate");
	guest = await createUser("guest");

	await owner.client.workspace.create({ name: "Dashtrend tests" });
	for (const [id, access] of [
		[PROJECT, "public"],
		[OTHER_PROJECT, "public"],
		[PRIVATE_PROJECT, "private"],
	] as const) {
		await owner.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access,
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const found = await owner.client.states.find({ projectId: id });
		states[id] = Object.fromEntries(found.map((s) => [s.name, s.id]));
	}
	await addMember(WORKSPACE, teammate.id, "member");
	await addMember(WORKSPACE, guest.id, "guest");
	for (const user of [teammate, guest]) {
		await addMember(PROJECT, user.id, "member");
		await addMember(OTHER_PROJECT, user.id, "member");
	}

	const dashboard = await owner.client.dashboards.create({
		workspaceId: WORKSPACE,
		name: "Trends",
	});
	await owner.client.dashboards.update({ id: dashboard.id, shared: true });
	dashboardId = dashboard.id;
});

afterEach(() => setSystemTime());

describe("trend gadgets", () => {
	test("days and weeks are counted in UTC, weeks from Monday", () => {
		const monday = Date.parse("2026-11-30T00:00:00Z");
		expect(
			countsBy(
				"day",
				[monday - 1, monday + 1, monday + 2],
				monday - DAY,
				monday,
			),
		).toEqual([
			{ start: "2026-11-29", count: 1 },
			{ start: "2026-11-30", count: 2 },
		]);
		// Times outside the period aren't counted.
		expect(countsBy("week", [monday - 30 * DAY], monday - DAY, monday)).toEqual(
			[
				{ start: "2026-11-23", count: 0 },
				{ start: "2026-11-30", count: 0 },
			],
		);
	});

	test("created vs completed counts what the Insights page counts", async () => {
		const s = states[PROJECT] as Record<string, string>;
		await seed(PROJECT, "Dtr done twice", NOW - 40 * DAY, [
			[s.Done as string, NOW - 20 * DAY],
			[s.Todo as string, NOW - 15 * DAY],
			[s.Done as string, NOW - 3 * DAY],
		]);
		await seed(PROJECT, "Dtr done early", NOW - 10 * DAY, [
			[s["In Progress"] as string, NOW - 9 * DAY],
			[s.Done as string, NOW - 3 * DAY],
		]);
		await seed(PROJECT, "Dtr still open", NOW - 3 * DAY, []);
		await seed(PROJECT, "Dtr done long ago", NOW - 100 * DAY, [
			[s.Done as string, NOW - 95 * DAY],
		]);
		setSystemTime(NOW);

		const monthly = await gadget("createdCompleted", {
			projectId: PROJECT,
			days: 30,
		});
		const data = (await run(teammate, monthly.id)) as {
			available: true;
			bucket: string;
			points: { start: string; created: number; completed: number }[];
			totals: { created: number; completed: number };
		};
		expect(data.available).toBe(true);
		expect(data.bucket).toBe("day");
		expect(data.points).toHaveLength(31);
		expect(data.totals).toEqual({ created: 2, completed: 2 });
		expect(data.points.find((p) => p.start === day(-3))).toEqual({
			start: day(-3),
			created: 1,
			completed: 2,
		});
		const insights = await teammate.client.insights.find({
			projectId: PROJECT,
			days: 30,
		});
		const done = insights.throughput.reduce((sum, w) => sum + w.items, 0);
		expect(data.totals.completed).toBe(done);

		const quarterly = await gadget("createdCompleted", {
			projectId: PROJECT,
			days: 90,
		});
		const weekly = (await run(teammate, quarterly.id)) as typeof data;
		expect(weekly.bucket).toBe("week");
		const quarter = await teammate.client.insights.find({
			projectId: PROJECT,
			days: 90,
		});
		// The same weeks, with the same done counts.
		expect(
			weekly.points.map((p) => ({ week: p.start, items: p.completed })),
		).toEqual(quarter.throughput);
		expect(weekly.totals.created).toBe(3);
	});

	test("a project the viewer can't read is not available, not an error", async () => {
		const hidden = await gadget("createdCompleted", {
			projectId: PRIVATE_PROJECT,
			days: 30,
		});
		expect(await run(owner, hidden.id)).toMatchObject({ available: true });
		expect(await run(teammate, hidden.id)).toEqual({
			available: false,
			message:
				"This project isn't available to you. It may be private or gone.",
		});
		const cycle = await gadget("cycle", {
			projectId: PRIVATE_PROJECT,
			cycleId: "current",
		});
		expect(await run(teammate, cycle.id)).toMatchObject({ available: false });
		const velocity = await gadget("velocity", {
			projectId: PRIVATE_PROJECT,
			count: 6,
		});
		expect(await run(teammate, velocity.id)).toMatchObject({
			available: false,
		});
	});

	test("the cycle gadget shows the cycle page's burn-up and progress", async () => {
		setSystemTime(NOW - 4 * DAY);
		const cycle = await owner.client.cycles.create({
			projectId: OTHER_PROJECT,
			name: "Dtr running",
			startDate: day(-4),
			endDate: day(5),
		});
		const s = states[OTHER_PROJECT] as Record<string, string>;
		for (const title of ["Dtr cycle one", "Dtr cycle two"]) {
			const issue = await owner.client.issue.create({
				title,
				description: "",
				state: s.Todo as string,
				workspaceId: WORKSPACE,
				projectId: OTHER_PROJECT,
				estimate: 3,
				cycleId: cycle.id,
			});
			if (title === "Dtr cycle one") {
				setSystemTime(NOW - 2 * DAY);
				await owner.client.issue.update({ id: issue.id, state: s.Done });
			}
		}
		await eventBus.drain();
		setSystemTime(NOW);

		const current = await gadget("cycle", {
			projectId: OTHER_PROJECT,
			cycleId: "current",
		});
		const data = (await run(teammate, current.id)) as {
			available: true;
			cycle: { id: string; progress: unknown };
			burnup: unknown;
		};
		expect(data.cycle.id).toBe(cycle.id);
		expect(data.burnup).toEqual(
			await teammate.client.cycles.burnup({ id: cycle.id }),
		);
		expect(data.burnup).toMatchObject({ unit: "points" });
		expect(data.cycle.progress).toEqual(
			(await teammate.client.cycles.findOne({ id: cycle.id })).progress,
		);

		// A cycle of another project can't be shown through this one.
		const elsewhere = await gadget("cycle", {
			projectId: PROJECT,
			cycleId: cycle.id,
		});
		expect(await run(teammate, elsewhere.id)).toEqual({
			available: false,
			message: "This cycle is gone.",
		});
		const idle = await gadget("cycle", {
			projectId: PROJECT,
			cycleId: "current",
		});
		expect(await run(teammate, idle.id)).toMatchObject({
			available: true,
			cycle: null,
		});
	});

	test("velocity lists completed cycles with the Cycles tab's numbers", async () => {
		setSystemTime(NOW - 30 * DAY);
		const past = await owner.client.cycles.create({
			projectId: OTHER_PROJECT,
			name: "Dtr past",
			startDate: day(-30),
			endDate: day(-20),
		});
		const s = states[OTHER_PROJECT] as Record<string, string>;
		for (const [title, state] of [
			["Dtr past done", s.Done],
			["Dtr past open", s.Todo],
		] as const) {
			await owner.client.issue.create({
				title,
				description: "",
				state: state as string,
				workspaceId: WORKSPACE,
				projectId: OTHER_PROJECT,
				estimate: 2,
				cycleId: past.id,
			});
		}
		await eventBus.drain();
		setSystemTime(NOW);

		const velocity = await gadget("velocity", {
			projectId: OTHER_PROJECT,
			count: 6,
		});
		const data = (await run(teammate, velocity.id)) as {
			available: true;
			cycles: { id: string; status: string; velocity: unknown }[];
		};
		const listed = await teammate.client.cycles.find({
			projectId: OTHER_PROJECT,
		});
		expect(data.cycles.map((c) => c.id)).toEqual([past.id]);
		expect(data.cycles[0]?.velocity).toEqual({
			committed: { items: 2, points: 4 },
			completed: { items: 1, points: 2 },
		});
		expect(data.cycles[0]?.velocity).toEqual(
			listed.find((c) => c.id === past.id)?.velocity,
		);
	});

	test("activity keeps to the chosen projects the viewer can read", async () => {
		await owner.client.issue.create({
			title: "Dtr activity in A",
			description: "",
			state: states[PROJECT]?.Backlog as string,
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		});
		await owner.client.issue.create({
			title: "Dtr activity in B",
			description: "",
			state: states[OTHER_PROJECT]?.Backlog as string,
			workspaceId: WORKSPACE,
			projectId: OTHER_PROJECT,
		});
		await eventBus.drain();

		const onlyA = await gadget("activity", {
			projectIds: [PROJECT, PRIVATE_PROJECT],
			limit: 50,
		});
		const data = (await run(teammate, onlyA.id)) as {
			available: true;
			events: { project: { id: string } | null }[];
			hidden: number;
		};
		expect(data.events.length).toBeGreaterThan(0);
		expect(new Set(data.events.map((e) => e.project?.id))).toEqual(
			new Set([PROJECT]),
		);
		expect(data.hidden).toBe(1);

		const hidden = await gadget("activity", {
			projectIds: [PRIVATE_PROJECT],
			limit: 10,
		});
		expect(await run(teammate, hidden.id)).toMatchObject({ available: false });
		expect(await run(guest, onlyA.id)).toEqual({
			available: false,
			message: "Activity is for the workspace's members.",
		});
	});

	test("my work shows each viewer their own assigned items", async () => {
		const backlog = states[PROJECT]?.Backlog as string;
		for (const [title, assignee] of [
			["Dtr mine", teammate.id],
			["Dtr theirs", owner.id],
		] as const) {
			await owner.client.issue.create({
				title,
				description: "",
				state: backlog,
				workspaceId: WORKSPACE,
				projectId: PROJECT,
				assignee,
			});
		}
		const mine = await gadget("myWork", { limit: 10 });
		const titles = async (user: User) =>
			((await run(user, mine.id)).items as { title: string }[]).map(
				(item) => item.title,
			);
		expect(await titles(teammate)).toEqual(["Dtr mine"]);
		expect(await titles(owner)).toContain("Dtr theirs");
		expect(await titles(owner)).not.toContain("Dtr mine");
	});
});
