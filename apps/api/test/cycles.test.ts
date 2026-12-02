import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "cycle_tests";
const PROJECT = "CYC";
const OTHER_PROJECT = "CYO";
const PRIVATE_PROJECT = "CYP";
// The burn-up tests need a current cycle that started days ago, so they get
// their own project rather than claiming those days in another.
const BURNUP_PROJECT = "CYB";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`cyc-${name}-${userCount}@example.test`,
		name,
		`cyc-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.10" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
let guest: User;
let outsider: User;
// State ids by name per project: Backlog, Todo, In Progress, Done.
const states: Record<string, Record<string, string>> = {};

// A day counted from today, in UTC like the API.
function day(offset: number) {
	const date = new Date();
	date.setUTCDate(date.getUTCDate() + offset);
	return date.toISOString().slice(0, 10);
}

let counter = 0;
// Each call hands out a stretch of days far from every other, so cycles made by
// different tests never overlap. Tests that need a status or an overlap use fixed days.
function window() {
	counter += 1;
	const start = 1000 + counter * 20;
	return { startDate: day(start), endDate: day(start + 9) };
}

// The same, but long over, so the cycle is completed.
function pastWindow() {
	counter += 1;
	const start = -1000 - counter * 20;
	return { startDate: day(start), endDate: day(start + 9) };
}

const newCycle = (name: string, dates = window(), projectId = PROJECT) => ({
	projectId,
	name,
	...dates,
});

const newIssue = (
	title: string,
	stateName = "Backlog",
	projectId = PROJECT,
) => ({
	title,
	description: "",
	state: states[projectId]?.[stateName] ?? "",
	workspaceId: WORKSPACE,
	projectId,
});

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

// Events are written by a subscriber after the call returns, so wait for them.
async function activityOf(issueId: string, count: number) {
	await eventBus.drain();
	const rows = (await admin.client.activity.findForIssue({ issueId })).filter(
		(row) => row.field === "cycle",
	);
	if (rows.length < count) throw new Error("The cycle events never arrived");
	return rows;
}

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	guest = await createUser("guest");
	outsider = await createUser("outsider");

	await admin.client.workspace.create({ name: "Cycle tests" });
	for (const [id, access] of [
		[PROJECT, "public"],
		[OTHER_PROJECT, "public"],
		[PRIVATE_PROJECT, "private"],
		[BURNUP_PROJECT, "public"],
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
	for (const user of [member, guest, outsider]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(PROJECT, member.id, "member");
	await addMember(PROJECT, guest.id, "guest");
	await addMember(OTHER_PROJECT, member.id, "member");
	await addMember(PRIVATE_PROJECT, member.id, "member");
	await addMember(BURNUP_PROJECT, member.id, "member");
});

describe("cycles", () => {
	test("creates, lists and derives the status from the dates", async () => {
		const past = await admin.client.cycles.create(
			newCycle("Past", { startDate: day(-30), endDate: day(-20) }),
		);
		const current = await admin.client.cycles.create(
			newCycle("Current", { startDate: day(-5), endDate: day(5) }),
		);
		const upcoming = await admin.client.cycles.create(
			newCycle("Upcoming", { startDate: day(10), endDate: day(20) }),
		);
		expect([past.status, current.status, upcoming.status]).toEqual([
			"completed",
			"current",
			"upcoming",
		]);

		const listed = await member.client.cycles.find({ projectId: PROJECT });
		const names = listed.map((cycle) => cycle.name);
		expect(names.indexOf("Past")).toBeLessThan(names.indexOf("Current"));
		expect(names.indexOf("Current")).toBeLessThan(names.indexOf("Upcoming"));
		expect(
			(await member.client.cycles.findOne({ id: current.id })).status,
		).toBe("current");
		// Another project's list doesn't include them.
		const elsewhere = await member.client.cycles.find({
			projectId: OTHER_PROJECT,
		});
		expect(elsewhere.map((cycle) => cycle.id)).not.toContain(current.id);
	});

	test("a one-day cycle is allowed; end before start and bad dates are refused", async () => {
		const dates = window();
		const single = await admin.client.cycles.create(
			newCycle("One day", {
				startDate: dates.startDate,
				endDate: dates.startDate,
			}),
		);
		expect(single.startDate).toBe(single.endDate);

		const other = window();
		await expectCode(
			admin.client.cycles.create(
				newCycle("Backwards", {
					startDate: other.endDate,
					endDate: other.startDate,
				}),
			),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.cycles.create(
				newCycle("Impossible", {
					startDate: "2099-02-30",
					endDate: "2099-03-02",
				}),
			),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.cycles.create(
				newCycle("Not a date", { startDate: "soon", endDate: other.endDate }),
			),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.cycles.create(newCycle("   ", other)),
			"BAD_REQUEST",
		);
	});

	test("caps cycle span at 366 days and bounds years to 1970–2100", async () => {
		const yearLong = await admin.client.cycles.create(
			newCycle(
				"Leap year",
				{ startDate: "2024-01-01", endDate: "2024-12-31" },
				OTHER_PROJECT,
			),
		);
		expect(yearLong.startDate).toBe("2024-01-01");
		expect(yearLong.endDate).toBe("2024-12-31");

		const minYear = await admin.client.cycles.create(
			newCycle(
				"Min year",
				{ startDate: "1970-01-01", endDate: "1970-01-14" },
				OTHER_PROJECT,
			),
		);
		expect(minYear.startDate).toBe("1970-01-01");

		const maxYear = await admin.client.cycles.create(
			newCycle(
				"Max year",
				{ startDate: "2100-12-18", endDate: "2100-12-31" },
				OTHER_PROJECT,
			),
		);
		expect(maxYear.endDate).toBe("2100-12-31");

		await expectCode(
			admin.client.cycles.create(
				newCycle(
					"Too long",
					{ startDate: "2050-01-01", endDate: "2051-01-02" },
					OTHER_PROJECT,
				),
			),
			"BAD_REQUEST",
		);

		for (const dates of [
			{ startDate: "0001-01-01", endDate: "0001-01-14" },
			{ startDate: "1969-12-31", endDate: "1970-01-05" },
			{ startDate: "2100-12-20", endDate: "2101-01-01" },
			{ startDate: "9999-12-01", endDate: "9999-12-31" },
			{ startDate: "0001-01-01", endDate: "9999-12-31" },
		]) {
			await expectCode(
				admin.client.cycles.create(
					newCycle("Out of range", dates, OTHER_PROJECT),
				),
				"BAD_REQUEST",
			);
		}

		// Updating one date or both dates cannot stretch a cycle past 366 days or out of range.
		const stretch = await admin.client.cycles.create(
			newCycle(
				"Stretch",
				{ startDate: "2052-06-01", endDate: "2052-06-14" },
				OTHER_PROJECT,
			),
		);
		await expectCode(
			admin.client.cycles.update({ id: stretch.id, endDate: "2053-06-02" }),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.cycles.update({ id: stretch.id, startDate: "2051-06-14" }),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.cycles.update({ id: stretch.id, endDate: "2101-01-01" }),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.cycles.update({ id: stretch.id, startDate: "1969-12-31" }),
			"BAD_REQUEST",
		);

		// Concurrent partial updates that each look valid alone can't exceed 366 days together.
		const race = await admin.client.cycles.create(
			newCycle(
				"Span race",
				{ startDate: "2055-06-01", endDate: "2055-06-10" },
				OTHER_PROJECT,
			),
		);
		const results = await Promise.allSettled([
			admin.client.cycles.update({ id: race.id, startDate: "2054-09-01" }),
			admin.client.cycles.update({ id: race.id, endDate: "2056-03-01" }),
		]);
		expect(
			results.filter((r) => r.status === "rejected").length,
		).toBeGreaterThanOrEqual(1);
		const afterRace = await admin.client.cycles.findOne({ id: race.id });
		const spanMs =
			Date.parse(`${afterRace.endDate}T00:00:00Z`) -
			Date.parse(`${afterRace.startDate}T00:00:00Z`);
		expect(spanMs / (24 * 60 * 60 * 1000) + 1).toBeLessThanOrEqual(366);
	});

	test("refuses overlapping cycles in a project, but not adjacent or other projects", async () => {
		const base = await admin.client.cycles.create(
			newCycle("Base", { startDate: day(3000), endDate: day(3009) }),
		);
		const overlaps: [string, string][] = [
			[day(2995), day(3000)], // touches the first day
			[day(3009), day(3015)], // touches the last day
			[day(3002), day(3004)], // inside
			[day(2990), day(3020)], // around
		];
		for (const [startDate, endDate] of overlaps) {
			await expectCode(
				admin.client.cycles.create(newCycle("Overlap", { startDate, endDate })),
				"CONFLICT",
			);
		}
		const next = await admin.client.cycles.create(
			newCycle("Next", { startDate: day(3010), endDate: day(3019) }),
		);
		await admin.client.cycles.create(
			newCycle(
				"Elsewhere",
				{ startDate: day(3000), endDate: day(3009) },
				OTHER_PROJECT,
			),
		);

		// Updating: moving into a neighbour is refused, a cycle never clashes with itself.
		await expectCode(
			admin.client.cycles.update({ id: next.id, startDate: day(3009) }),
			"CONFLICT",
		);
		const renamed = await admin.client.cycles.update({
			id: base.id,
			name: "Base renamed",
			endDate: day(3009),
		});
		expect(renamed.name).toBe("Base renamed");
		const shrunk = await admin.client.cycles.update({
			id: base.id,
			endDate: day(3005),
		});
		expect(shrunk.endDate).toBe(day(3005));
		expect(shrunk.startDate).toBe(day(3000));
		// An end before the stored start is refused even when only one date is sent.
		await expectCode(
			admin.client.cycles.update({ id: base.id, endDate: day(2990) }),
			"BAD_REQUEST",
		);
	});

	test("simultaneous requests for the same days can't both succeed", async () => {
		const dates = window();
		const results = await Promise.allSettled(
			Array.from({ length: 5 }, (_, i) =>
				admin.client.cycles.create(newCycle(`Race ${i}`, dates)),
			),
		);
		expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
	});

	test("a goal is set, kept, cleared and limited to 500 characters", async () => {
		const created = await admin.client.cycles.create({
			...newCycle("With a goal"),
			goal: "  Ship the board filters.  ",
		});
		expect(created.goal).toBe("Ship the board filters.");
		const plain = await admin.client.cycles.create(newCycle("No goal"));
		expect(plain.goal).toBeNull();
		const blank = await admin.client.cycles.create({
			...newCycle("Blank goal"),
			goal: "   ",
		});
		expect(blank.goal).toBeNull();

		const set = await admin.client.cycles.update({
			id: plain.id,
			goal: "Line one\nLine two",
		});
		expect(set.goal).toBe("Line one\nLine two");
		const renamed = await admin.client.cycles.update({
			id: plain.id,
			name: "Renamed",
		});
		expect(renamed.goal).toBe("Line one\nLine two");

		const listed = await member.client.cycles.find({ projectId: PROJECT });
		expect(listed.find((c) => c.id === created.id)?.goal).toBe(
			"Ship the board filters.",
		);
		expect((await member.client.cycles.findOne({ id: plain.id })).goal).toBe(
			"Line one\nLine two",
		);

		await admin.client.cycles.update({ id: plain.id, goal: "" });
		expect(
			(await member.client.cycles.findOne({ id: plain.id })).goal,
		).toBeNull();
		await admin.client.cycles.update({ id: created.id, goal: null });
		expect(
			(await member.client.cycles.findOne({ id: created.id })).goal,
		).toBeNull();

		await expectCode(
			admin.client.cycles.update({ id: plain.id, goal: "x".repeat(501) }),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.cycles.create({
				...newCycle("Too long"),
				goal: "x".repeat(501),
			}),
			"BAD_REQUEST",
		);
		const longest = await admin.client.cycles.update({
			id: plain.id,
			goal: "x".repeat(500),
		});
		expect(longest.goal).toHaveLength(500);
	});

	test("empty ids and unknown cycles are rejected", async () => {
		await expectCode(
			admin.client.cycles.update({ id: "", name: "x" }),
			"BAD_REQUEST",
		);
		await expectCode(admin.client.cycles.delete({ id: "" }), "BAD_REQUEST");
		await expectCode(
			admin.client.cycles.update({ id: "nope", name: "x" }),
			"NOT_FOUND",
		);
		await expectCode(admin.client.cycles.findOne({ id: "nope" }), "NOT_FOUND");
		await expectCode(
			admin.client.cycles.find({ projectId: "NOPE" }),
			"NOT_FOUND",
		);
	});
});

describe("permissions", () => {
	test("only project admins manage cycles; guests and members read or assign", async () => {
		const cycle = await admin.client.cycles.create(newCycle("Managed"));

		for (const user of [member, guest]) {
			await expectCode(
				user.client.cycles.create(newCycle("Nope")),
				"FORBIDDEN",
			);
			await expectCode(
				user.client.cycles.update({ id: cycle.id, name: "Nope" }),
				"FORBIDDEN",
			);
			await expectCode(
				user.client.cycles.delete({ id: cycle.id }),
				"FORBIDDEN",
			);
			expect((await user.client.cycles.findOne({ id: cycle.id })).id).toBe(
				cycle.id,
			);
		}

		const issue = await member.client.issue.create(newIssue("Assignable"));
		const assigned = await member.client.issue.update({
			id: issue.id,
			cycleId: cycle.id,
		});
		expect(assigned.cycleId).toBe(cycle.id);
		await expectCode(
			guest.client.issue.update({ id: issue.id, cycleId: null }),
			"FORBIDDEN",
		);
	});

	test("archived projects are read-only", async () => {
		const cycle = await admin.client.cycles.create(newCycle("Archived"));
		const other = await admin.client.cycles.create(newCycle("Archived 2"));
		const issue = await member.client.issue.create(newIssue("Archived item"));
		await member.client.issue.update({ id: issue.id, cycleId: cycle.id });

		await admin.client.project.archive({ projectId: PROJECT });
		try {
			await expectCode(
				admin.client.cycles.create(newCycle("Late")),
				"FORBIDDEN",
			);
			await expectCode(
				admin.client.cycles.update({ id: cycle.id, name: "Late" }),
				"FORBIDDEN",
			);
			await expectCode(
				admin.client.cycles.delete({ id: cycle.id }),
				"FORBIDDEN",
			);
			await expectCode(
				member.client.issue.update({ id: issue.id, cycleId: other.id }),
				"FORBIDDEN",
			);
			await expectCode(
				member.client.cycles.moveUnfinished({
					fromCycleId: cycle.id,
					toCycleId: other.id,
				}),
				"FORBIDDEN",
			);
			expect((await admin.client.cycles.findOne({ id: cycle.id })).id).toBe(
				cycle.id,
			);
		} finally {
			await admin.client.project.unarchive({ projectId: PROJECT });
		}
	});

	test("a private project's cycles look missing to people who can't read it", async () => {
		const cycle = await admin.client.cycles.create(
			newCycle("Secret", window(), PRIVATE_PROJECT),
		);
		const item = await admin.client.issue.create(
			newIssue("Secret item", "Backlog", PRIVATE_PROJECT),
		);
		await admin.client.issue.update({ id: item.id, cycleId: cycle.id });
		const target = await admin.client.cycles.create(
			newCycle("Secret 2", window(), PRIVATE_PROJECT),
		);

		await expectCode(
			outsider.client.cycles.find({ projectId: PRIVATE_PROJECT }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.cycles.findOne({ id: cycle.id }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.cycles.create(
				newCycle("Probe", window(), PRIVATE_PROJECT),
			),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.cycles.update({ id: cycle.id, name: "Probe" }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.cycles.delete({ id: cycle.id }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.cycles.moveUnfinished({
				fromCycleId: cycle.id,
				toCycleId: target.id,
			}),
			"NOT_FOUND",
		);
		// The same answer as for an id that was never there.
		await expectCode(
			outsider.client.cycles.findOne({ id: "never-existed" }),
			"NOT_FOUND",
		);
		// The assignment is logged, but only people in the project see it in the feed.
		await activityOf(item.id, 1);
		const seenBy = async (user: User) =>
			(
				await user.client.activity.findWorkspace({ workspaceId: WORKSPACE })
			).events.filter((event) => event.issue?.id === item.id);
		expect((await seenBy(member)).length).toBeGreaterThan(0);
		expect(await seenBy(outsider)).toEqual([]);
		// And nothing happened to the item.
		expect((await admin.client.issue.find({ issueId: item.id })).cycleId).toBe(
			cycle.id,
		);
	});
});

describe("work items in cycles", () => {
	test("sets, changes and clears a cycle; it must be in the same project", async () => {
		const a = await admin.client.cycles.create(newCycle("A"));
		const b = await admin.client.cycles.create(newCycle("B"));
		const elsewhere = await admin.client.cycles.create(
			newCycle("Elsewhere", window(), OTHER_PROJECT),
		);
		const issue = await member.client.issue.create(newIssue("Item"));
		expect(issue.cycleId).toBeNull();

		expect(
			(await member.client.issue.update({ id: issue.id, cycleId: a.id }))
				.cycleId,
		).toBe(a.id);
		expect(
			(await member.client.issue.update({ id: issue.id, cycleId: b.id }))
				.cycleId,
		).toBe(b.id);
		// The board's list carries it, for filtering.
		const listed = (await member.client.issues.find({ projectId: PROJECT }))
			.items;
		expect(listed.find((i) => i.id === issue.id)?.cycleId).toBe(b.id);

		await expectCode(
			member.client.issue.update({ id: issue.id, cycleId: elsewhere.id }),
			"BAD_REQUEST",
		);
		await expectCode(
			member.client.issue.update({ id: issue.id, cycleId: "missing" }),
			"BAD_REQUEST",
		);
		await expectCode(
			member.client.issue.update({ id: issue.id, cycleId: "" }),
			"BAD_REQUEST",
		);
		expect(
			(await member.client.issue.find({ issueId: issue.id })).cycleId,
		).toBe(b.id);

		expect(
			(await member.client.issue.update({ id: issue.id, cycleId: null }))
				.cycleId,
		).toBeNull();
	});

	test("progress counts items by state group", async () => {
		const cycle = await admin.client.cycles.create(newCycle("Progress"));
		for (const [title, stateName] of [
			["P1", "Backlog"],
			["P2", "Todo"],
			["P3", "In Progress"],
			["P4", "In Progress"],
			["P5", "Done"],
		] as const) {
			const issue = await member.client.issue.create(
				newIssue(title, stateName),
			);
			await member.client.issue.update({ id: issue.id, cycleId: cycle.id });
		}
		const { progress } = await member.client.cycles.findOne({ id: cycle.id });
		expect(progress).toEqual({
			total: 5,
			backlog: 1,
			unstarted: 1,
			started: 2,
			completed: 1,
			cancelled: 0,
			points: { total: 0, completed: 0 },
		});
		const listed = await member.client.cycles.find({ projectId: PROJECT });
		expect(listed.find((c) => c.id === cycle.id)?.progress.total).toBe(5);
	});

	test("progress totals story points, done and overall, without cancelled items", async () => {
		const cancelled = await admin.client.state.create({
			projectId: PROJECT,
			name: "Won't do",
			color: "#999999",
			group: "cancelled",
		});
		const cycle = await admin.client.cycles.create(newCycle("Points"));
		for (const [title, stateName, estimate] of [
			["Three", "Done", 3],
			["Five", "In Progress", 5],
			["Eight", "Todo", 8],
		] as const) {
			await member.client.issue.create({
				...newIssue(title, stateName),
				cycleId: cycle.id,
				estimate,
			});
		}
		await member.client.issue.create({
			...newIssue("Unestimated", "Todo"),
			cycleId: cycle.id,
		});
		await member.client.issue.create({
			...newIssue("Dropped"),
			state: cancelled.id,
			cycleId: cycle.id,
			estimate: 13,
		});

		const { progress } = await member.client.cycles.findOne({ id: cycle.id });
		expect(progress.points).toEqual({ total: 16, completed: 3 });
		const listed = await member.client.cycles.find({ projectId: PROJECT });
		expect(listed.find((c) => c.id === cycle.id)?.progress.points).toEqual({
			total: 16,
			completed: 3,
		});
	});

	test("logs a cycle change in the item timeline and the workspace feed", async () => {
		const cycle = await admin.client.cycles.create(newCycle("Logged"));
		const issue = await member.client.issue.create(newIssue("Logged item"));
		await member.client.issue.update({ id: issue.id, cycleId: cycle.id });
		await member.client.issue.update({ id: issue.id, cycleId: null });
		// Setting what is already there logs nothing.
		await member.client.issue.update({ id: issue.id, cycleId: null });

		const rows = await activityOf(issue.id, 2);
		expect(rows.map((r) => [r.action, r.oldValue, r.newValue])).toEqual([
			["issue.updated", null, "Logged"],
			["issue.updated", "Logged", null],
		]);

		const feed = await member.client.activity.findWorkspace({
			workspaceId: WORKSPACE,
		});
		const entries = feed.events.filter(
			(event) =>
				event.issue?.id === issue.id && event.details.field === "cycle",
		);
		expect(entries.length).toBe(2);
		expect(entries.map((e) => e.details.to)).toContain("Logged");
	});
});

describe("creating a work item in a cycle", () => {
	test("stores the cycle and logs it by name", async () => {
		const cycle = await admin.client.cycles.create(newCycle("Created in"));
		const issue = await member.client.issue.create({
			...newIssue("Born in a cycle"),
			cycleId: cycle.id,
		});
		expect(issue.cycleId).toBe(cycle.id);

		const listed = (await member.client.issues.find({ projectId: PROJECT }))
			.items;
		expect(listed.find((i) => i.id === issue.id)?.cycleId).toBe(cycle.id);

		const rows = await activityOf(issue.id, 1);
		expect(rows.map((r) => [r.action, r.oldValue, r.newValue])).toEqual([
			["issue.updated", null, "Created in"],
		]);
	});

	test("refuses a cycle of another project, a missing one and an empty id", async () => {
		const elsewhere = await admin.client.cycles.create(
			newCycle("Other project", window(), OTHER_PROJECT),
		);
		for (const cycleId of [elsewhere.id, "no-such-cycle", ""]) {
			await expectCode(
				member.client.issue.create({ ...newIssue("Refused"), cycleId }),
				"BAD_REQUEST",
			);
		}
	});
});

describe("moving unfinished items", () => {
	test("moves only unfinished items and logs each one", async () => {
		const from = await admin.client.cycles.create(newCycle("From"));
		const to = await admin.client.cycles.create(newCycle("To"));
		const make = async (title: string, stateName: string) => {
			const issue = await member.client.issue.create(
				newIssue(title, stateName),
			);
			await member.client.issue.update({ id: issue.id, cycleId: from.id });
			return issue;
		};
		const todo = await make("M-todo", "Todo");
		const doing = await make("M-doing", "In Progress");
		const done = await make("M-done", "Done");

		const result = await member.client.cycles.moveUnfinished({
			fromCycleId: from.id,
			toCycleId: to.id,
		});
		expect(result.moved).toBe(2);

		const cycleOf = async (id: string) =>
			(await member.client.issue.find({ issueId: id })).cycleId;
		expect(await cycleOf(todo.id)).toBe(to.id);
		expect(await cycleOf(doing.id)).toBe(to.id);
		expect(await cycleOf(done.id)).toBe(from.id);

		const rows = await activityOf(todo.id, 2);
		expect(rows.at(-1)?.oldValue).toBe("From");
		expect(rows.at(-1)?.newValue).toBe("To");
		// The finished item was left alone and logged only its own assignment.
		expect((await activityOf(done.id, 1)).length).toBe(1);

		// Nothing left to move is not an error.
		expect(
			(
				await member.client.cycles.moveUnfinished({
					fromCycleId: from.id,
					toCycleId: to.id,
				})
			).moved,
		).toBe(0);
	});

	test("the target must be another cycle in the same project; guests can't", async () => {
		const from = await admin.client.cycles.create(newCycle("From 2"));
		const elsewhere = await admin.client.cycles.create(
			newCycle("Elsewhere 2", window(), OTHER_PROJECT),
		);
		const to = await admin.client.cycles.create(newCycle("To 2"));
		const issue = await member.client.issue.create(newIssue("Stay"));
		await member.client.issue.update({ id: issue.id, cycleId: from.id });

		for (const toCycleId of [from.id, elsewhere.id, "missing"]) {
			await expectCode(
				member.client.cycles.moveUnfinished({
					fromCycleId: from.id,
					toCycleId,
				}),
				"BAD_REQUEST",
			);
		}
		await expectCode(
			member.client.cycles.moveUnfinished({
				fromCycleId: from.id,
				toCycleId: "",
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			guest.client.cycles.moveUnfinished({
				fromCycleId: from.id,
				toCycleId: to.id,
			}),
			"FORBIDDEN",
		);
		expect(
			(await member.client.issue.find({ issueId: issue.id })).cycleId,
		).toBe(from.id);
	});
});

describe("deleting a cycle", () => {
	test("keeps its items without a cycle and logs each one", async () => {
		const cycle = await admin.client.cycles.create(newCycle("Doomed"));
		const issue = await member.client.issue.create(newIssue("Survivor"));
		await member.client.issue.update({ id: issue.id, cycleId: cycle.id });

		await admin.client.cycles.delete({ id: cycle.id });

		const after = await member.client.issue.find({ issueId: issue.id });
		expect(after.cycleId).toBeNull();
		await expectCode(
			member.client.cycles.findOne({ id: cycle.id }),
			"NOT_FOUND",
		);

		const rows = await activityOf(issue.id, 2);
		expect(rows.at(-1)?.oldValue).toBe("Doomed");
		expect(rows.at(-1)?.newValue).toBeNull();
	});
});

describe("burn-up", () => {
	const at = (date: string, hour: number) =>
		Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00Z`);

	type Seed = {
		title: string;
		state: string;
		cycleId: string | null;
		estimate: number | null;
	};
	type SeedLog = {
		action?: string;
		field?: string;
		oldValue?: string | null;
		newValue?: string | null;
		metadata?: Record<string, unknown>;
		createdAt: number;
	};

	// Items with exactly the history given: the rows are set to their final state
	// and the logs the API wrote on creation are swapped for the seeded ones.
	async function seed(item: Seed, logs: SeedLog[]) {
		const issue = await admin.client.issue.create(
			newIssue(item.title, "Backlog", BURNUP_PROJECT),
		);
		await eventBus.drain();
		await sql`DELETE FROM activity_logs WHERE entityId = ${issue.id}`;
		await sql`
			UPDATE issue SET
				state = ${states[BURNUP_PROJECT]?.[item.state]},
				cycleId = ${item.cycleId},
				estimate = ${item.estimate}
			WHERE id = ${issue.id}
		`;
		for (const log of logs) {
			const field = log.field ?? null;
			await sql`INSERT INTO activity_logs ${sql({
				id: crypto.randomUUID(),
				workspaceId: WORKSPACE,
				entityType: "issue",
				entityId: issue.id,
				action:
					log.action ??
					(field === "status" ? "status_changed" : "issue.updated"),
				actorId: admin.id,
				field,
				oldValue: log.oldValue ?? null,
				newValue: log.newValue ?? null,
				metadata: JSON.stringify({ field, ...log.metadata }),
				createdAt: log.createdAt,
			})}`;
		}
		return issue;
	}

	test("replays history into daily scope and completed numbers", async () => {
		const [d0, d1, d2, today] = [day(-3), day(-2), day(-1), day(0)] as [
			string,
			string,
			string,
			string,
		];
		const cycle = await admin.client.cycles.create(
			newCycle("Burnup", { startDate: d0, endDate: day(6) }, BURNUP_PROJECT),
		);
		const before = at(day(-10), 9);
		const created = { action: "created", createdAt: before };
		const joined = {
			field: "cycle",
			newValue: "Burnup",
			metadata: { oldCycleId: null, newCycleId: cycle.id },
			createdAt: before + 1,
		};
		const status = (from: string, to: string, createdAt: number) => ({
			field: "status",
			oldValue: states[BURNUP_PROJECT]?.[from],
			newValue: states[BURNUP_PROJECT]?.[to],
			createdAt,
		});

		// In scope from the start, finished on day 2.
		await seed(
			{ title: "Early", state: "Done", cycleId: cycle.id, estimate: 3 },
			[created, joined, status("Todo", "Done", at(d1, 12))],
		);
		// In scope from the start, finished on day 3.
		await seed(
			{ title: "Later", state: "Done", cycleId: cycle.id, estimate: 5 },
			[created, joined, status("In Progress", "Done", at(d2, 15))],
		);
		// Created and added on day 2.
		await seed(
			{ title: "Added", state: "Todo", cycleId: cycle.id, estimate: 2 },
			[
				{ action: "created", createdAt: at(d1, 9) },
				{ ...joined, createdAt: at(d1, 10) },
			],
		);
		// Re-estimated from 1 to 8 on day 3.
		await seed(
			{ title: "Re-estimated", state: "Todo", cycleId: cycle.id, estimate: 8 },
			[
				created,
				joined,
				{
					field: "estimate",
					oldValue: "1",
					newValue: "8",
					createdAt: at(d2, 9),
				},
			],
		);
		// Taken out on day 3.
		await seed(
			{ title: "Removed", state: "Todo", cycleId: null, estimate: 4 },
			[
				created,
				joined,
				{
					field: "cycle",
					oldValue: "Burnup",
					metadata: { oldCycleId: cycle.id, newCycleId: null },
					createdAt: at(d2, 11),
				},
			],
		);
		// Logged before cycle changes carried ids: only the name says which cycle.
		await seed({ title: "Legacy", state: "Todo", cycleId: null, estimate: 1 }, [
			created,
			{ field: "cycle", newValue: "Burnup", createdAt: before + 1 },
			{ field: "cycle", oldValue: "Burnup", createdAt: at(d1, 14) },
		]);
		// In another cycle of the project the whole time.
		const other = await admin.client.cycles.create(
			newCycle("Unrelated", window(), BURNUP_PROJECT),
		);
		await seed(
			{ title: "Unrelated", state: "Done", cycleId: other.id, estimate: 40 },
			[
				created,
				{
					field: "cycle",
					newValue: "Unrelated",
					metadata: { oldCycleId: null, newCycleId: other.id },
					createdAt: before + 1,
				},
			],
		);

		expect(await member.client.cycles.burnup({ id: cycle.id })).toEqual({
			unit: "points",
			days: [
				{ day: d0, scope: 14, completed: 0 },
				{ day: d1, scope: 15, completed: 3 },
				{ day: d2, scope: 18, completed: 8 },
				{ day: today, scope: 18, completed: 8 },
			],
		});
	});

	test("counts items when nothing is estimated, through the last day", async () => {
		const [d0, d1, d2] = [day(-50), day(-49), day(-48)] as [
			string,
			string,
			string,
		];
		const cycle = await admin.client.cycles.create(
			newCycle("Unestimated", { startDate: d0, endDate: d2 }, BURNUP_PROJECT),
		);
		const joined = {
			field: "cycle",
			newValue: "Unestimated",
			metadata: { oldCycleId: null, newCycleId: cycle.id },
			createdAt: at(day(-60), 9),
		};
		await seed(
			{ title: "Count 1", state: "Done", cycleId: cycle.id, estimate: null },
			[
				joined,
				{
					field: "status",
					oldValue: states[BURNUP_PROJECT]?.Todo,
					createdAt: at(d1, 12),
				},
			],
		);
		await seed(
			{ title: "Count 2", state: "Todo", cycleId: cycle.id, estimate: null },
			[joined],
		);

		expect(await member.client.cycles.burnup({ id: cycle.id })).toEqual({
			unit: "items",
			days: [
				{ day: d0, scope: 2, completed: 0 },
				{ day: d1, scope: 2, completed: 1 },
				{ day: d2, scope: 2, completed: 1 },
			],
		});
	});

	test("keeps the group of a deleted state for days before it was deleted", async () => {
		const [d0, d1, d2] = [day(-40), day(-39), day(-38)] as [
			string,
			string,
			string,
		];
		const cycle = await admin.client.cycles.create(
			newCycle("Deleted state", { startDate: d0, endDate: d2 }, BURNUP_PROJECT),
		);
		const shipped = await admin.client.state.create({
			projectId: BURNUP_PROJECT,
			name: "Shipped",
			color: "#00aa00",
			group: "completed",
		});
		const issue = await seed(
			{ title: "Shipped", state: "Todo", cycleId: cycle.id, estimate: null },
			[
				{
					field: "cycle",
					newValue: "Deleted state",
					metadata: { oldCycleId: null, newCycleId: cycle.id },
					createdAt: at(day(-50), 9),
				},
				{
					field: "status",
					oldValue: states[BURNUP_PROJECT]?.Todo,
					newValue: shipped.id,
					createdAt: at(d1, 12),
				},
			],
		);
		await sql`UPDATE issue SET state = ${shipped.id} WHERE id = ${issue.id}`;

		await admin.client.state.delete({
			id: shipped.id,
			moveToStateId: states[BURNUP_PROJECT]?.Done ?? "",
		});
		await eventBus.drain();

		expect(await member.client.cycles.burnup({ id: cycle.id })).toEqual({
			unit: "items",
			days: [
				{ day: d0, scope: 1, completed: 0 },
				{ day: d1, scope: 1, completed: 1 },
				{ day: d2, scope: 1, completed: 1 },
			],
		});
	});

	test("is empty for an upcoming cycle", async () => {
		const cycle = await admin.client.cycles.create(newCycle("Not yet"));
		const issue = await member.client.issue.create({
			...newIssue("Planned"),
			cycleId: cycle.id,
			estimate: 3,
		});
		expect(issue.cycleId).toBe(cycle.id);
		expect(await member.client.cycles.burnup({ id: cycle.id })).toEqual({
			unit: "items",
			days: [],
		});
	});

	test("caps burn-up days even for a pre-existing multi-millennium row", async () => {
		const id = crypto.randomUUID();
		await sql`INSERT INTO cycle ${sql({
			id,
			projectId: OTHER_PROJECT,
			name: "Legacy giant",
			startDate: "0001-01-01",
			endDate: "9999-12-31",
			goal: null,
			createdBy: admin.id,
			createdAt: Date.now(),
		})}`;
		const result = await member.client.cycles.burnup({ id });
		expect(result.days).toHaveLength(366);
		await admin.client.cycles.delete({ id });
	});

	test("a private project's burn-up looks missing to people who can't read it", async () => {
		const cycle = await admin.client.cycles.create(
			newCycle("Secret burn-up", window(), PRIVATE_PROJECT),
		);
		await expectCode(
			outsider.client.cycles.burnup({ id: cycle.id }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.cycles.burnup({ id: "never-existed" }),
			"NOT_FOUND",
		);
		expect((await member.client.cycles.burnup({ id: cycle.id })).days).toEqual(
			[],
		);
	});

	test("cycle changes log the cycle ids", async () => {
		const a = await admin.client.cycles.create(newCycle("Id A"));
		const b = await admin.client.cycles.create(newCycle("Id B"));
		const issue = await member.client.issue.create({
			...newIssue("Tracked"),
			cycleId: a.id,
		});
		await member.client.issue.update({ id: issue.id, cycleId: b.id });
		await activityOf(issue.id, 2);

		const rows = (await sql`
			SELECT oldValue, newValue,
				json_extract(metadata, '$.oldCycleId') AS oldCycleId,
				json_extract(metadata, '$.newCycleId') AS newCycleId
			FROM activity_logs
			WHERE entityId = ${issue.id} AND field = 'cycle'
			ORDER BY createdAt, rowid
		`) as Record<string, string | null>[];
		expect(rows).toEqual([
			{ oldValue: null, newValue: "Id A", oldCycleId: null, newCycleId: a.id },
			{
				oldValue: "Id A",
				newValue: "Id B",
				oldCycleId: a.id,
				newCycleId: b.id,
			},
		]);
	});
});

describe("velocity", () => {
	let cancelledState: string;
	beforeAll(async () => {
		cancelledState = (
			await admin.client.state.create({
				projectId: PROJECT,
				name: "Abandoned",
				color: "#888888",
				group: "cancelled",
			})
		).id;
	});

	async function fill(cycleId: string) {
		const make = (title: string, state: string, estimate: number) =>
			member.client.issue.create({
				...newIssue(title),
				state,
				cycleId,
				estimate,
			});
		const ids = states[PROJECT] as Record<string, string>;
		return {
			done: await make("V-done", ids.Done as string, 3),
			doing: await make("V-doing", ids["In Progress"] as string, 5),
			dropped: await make("V-dropped", cancelledState, 8),
		};
	}

	const frozen = {
		committed: { items: 2, points: 8 },
		completed: { items: 1, points: 3 },
	};

	const velocityOf = async (cycleId: string) => ({
		one: (await member.client.cycles.findOne({ id: cycleId })).velocity,
		listed: (await member.client.cycles.find({ projectId: PROJECT })).find(
			(c) => c.id === cycleId,
		)?.velocity,
	});

	test("a completed cycle keeps its numbers after moves and edits", async () => {
		const past = await admin.client.cycles.create(
			newCycle("Sprint past", pastWindow()),
		);
		const next = await admin.client.cycles.create(newCycle("Sprint next"));
		const { done, dropped } = await fill(past.id);

		expect(await velocityOf(past.id)).toEqual({ one: frozen, listed: frozen });

		expect(
			(
				await member.client.cycles.moveUnfinished({
					fromCycleId: past.id,
					toCycleId: next.id,
				})
			).moved,
		).toBe(1);
		await member.client.issue.update({ id: done.id, estimate: 13 });
		await member.client.issue.update({
			id: dropped.id,
			state: states[PROJECT]?.Done,
		});

		expect(await velocityOf(past.id)).toEqual({ one: frozen, listed: frozen });
		// Progress still follows the items as they are now.
		const { progress } = await member.client.cycles.findOne({ id: past.id });
		expect(progress.points).toEqual({ total: 21, completed: 21 });
	});

	test("a cycle that hasn't ended has no velocity", async () => {
		const upcoming = await admin.client.cycles.create(newCycle("Not yet"));
		await fill(upcoming.id);
		expect(await velocityOf(upcoming.id)).toEqual({ one: null, listed: null });

		const endsToday = await admin.client.cycles.create(
			newCycle(
				"Ends today",
				{ startDate: day(-3), endDate: day(0) },
				OTHER_PROJECT,
			),
		);
		expect(endsToday.status).toBe("current");
		expect(endsToday.velocity).toBeNull();
	});

	test("moving items out of a completed cycle nobody read freezes it first", async () => {
		const past = await admin.client.cycles.create(
			newCycle("Unread", pastWindow()),
		);
		const next = await admin.client.cycles.create(newCycle("Unread next"));
		await fill(past.id);

		await member.client.cycles.moveUnfinished({
			fromCycleId: past.id,
			toCycleId: next.id,
		});
		expect(await velocityOf(past.id)).toEqual({ one: frozen, listed: frozen });
		// Moving out of a cycle that isn't over doesn't freeze it.
		const after = await admin.client.cycles.create(newCycle("Unread after"));
		await member.client.cycles.moveUnfinished({
			fromCycleId: next.id,
			toCycleId: after.id,
		});
		expect(
			(await member.client.cycles.findOne({ id: next.id })).velocity,
		).toBeNull();
	});

	test("editing or deleting items of a completed cycle nobody read keeps its velocity", async () => {
		const ids = states[PROJECT] as Record<string, string>;
		const edits: [
			string,
			(items: Awaited<ReturnType<typeof fill>>) => Promise<unknown>,
		][] = [
			[
				"estimate",
				({ done }) => member.client.issue.update({ id: done.id, estimate: 13 }),
			],
			[
				"state",
				({ doing }) =>
					member.client.issue.update({ id: doing.id, state: ids.Done }),
			],
			[
				"cycle",
				({ done }) =>
					member.client.issue.update({ id: done.id, cycleId: null }),
			],
			["delete", ({ doing }) => member.client.issue.delete({ id: doing.id })],
		];
		for (const [name, edit] of edits) {
			const past = await admin.client.cycles.create(
				newCycle(`Edited ${name}`, pastWindow()),
			);
			await edit(await fill(past.id));
			expect({ name, ...(await velocityOf(past.id)) }).toEqual({
				name,
				one: frozen,
				listed: frozen,
			});
		}
	});

	test("changing or deleting a state keeps the velocity of a completed cycle nobody read", async () => {
		const review = async () =>
			(
				await admin.client.state.create({
					projectId: PROJECT,
					name: `Review ${crypto.randomUUID().slice(0, 8)}`,
					color: "#123456",
					group: "started",
				})
			).id;
		const ids = states[PROJECT] as Record<string, string>;

		const regrouped = await review();
		const first = await admin.client.cycles.create(
			newCycle("Regrouped", pastWindow()),
		);
		await fill(first.id);
		await member.client.issue.create({
			...newIssue("V-review"),
			state: regrouped,
			cycleId: first.id,
			estimate: 2,
		});
		await admin.client.state.update({ id: regrouped, group: "completed" });

		const deleted = await review();
		const second = await admin.client.cycles.create(
			newCycle("State deleted", pastWindow()),
		);
		await fill(second.id);
		await member.client.issue.create({
			...newIssue("V-review"),
			state: deleted,
			cycleId: second.id,
			estimate: 2,
		});
		await admin.client.state.delete({
			id: deleted,
			moveToStateId: ids.Done as string,
		});

		const withReview = {
			committed: { items: 3, points: 10 },
			completed: { items: 1, points: 3 },
		};
		expect(await velocityOf(first.id)).toEqual({
			one: withReview,
			listed: withReview,
		});
		expect(await velocityOf(second.id)).toEqual({
			one: withReview,
			listed: withReview,
		});
	});

	test("moving existing items into an empty completed cycle doesn't freeze it early", async () => {
		const past = await admin.client.cycles.create(
			newCycle("Backfilled by moves", pastWindow()),
		);
		const ids = states[PROJECT] as Record<string, string>;
		for (const [title, state, estimate] of [
			["V-move-done", ids.Done, 3],
			["V-move-doing", ids["In Progress"], 5],
		] as const) {
			const item = await member.client.issue.create({
				...newIssue(title),
				state: state as string,
				estimate,
			});
			await member.client.issue.update({ id: item.id, cycleId: past.id });
		}
		const both = {
			committed: { items: 2, points: 8 },
			completed: { items: 1, points: 3 },
		};
		expect(await velocityOf(past.id)).toEqual({ one: both, listed: both });
	});

	test("an empty completed cycle shows zeros until it gets items", async () => {
		const past = await admin.client.cycles.create(
			newCycle("Backfilled", pastWindow()),
		);
		expect(past.velocity).toEqual({
			committed: { items: 0, points: 0 },
			completed: { items: 0, points: 0 },
		});
		await fill(past.id);
		expect(await velocityOf(past.id)).toEqual({ one: frozen, listed: frozen });
	});

	test("moving a completed cycle's end into the future clears its velocity", async () => {
		const dates = pastWindow();
		const past = await admin.client.cycles.create(newCycle("Reopened", dates));
		const { done } = await fill(past.id);
		expect(
			(await member.client.cycles.findOne({ id: past.id })).velocity,
		).toEqual(frozen);

		// Another day in the past keeps the frozen numbers.
		await member.client.issue.update({ id: done.id, estimate: 13 });
		const moved = await admin.client.cycles.update({
			id: past.id,
			endDate: dates.startDate,
		});
		expect(moved.velocity).toEqual(frozen);

		const reopened = await admin.client.cycles.update({
			id: past.id,
			...window(),
		});
		expect(reopened.status).toBe("upcoming");
		expect(reopened.velocity).toBeNull();
	});
});
