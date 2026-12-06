import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { eventBus } = await import("@smelp/events");
const { router } = await import("../src/router");

const auth = new Auth();
const sql = new DB().sqlite;

const WORKSPACE = "search_more";
const PROJECT = "SMO";
// Every relative day counts from this, so the clock never matters.
const TODAY = "2026-06-15";
const at = (day: string, hour = 12) =>
	Date.parse(`${day}T00:00:00Z`) + hour * 60 * 60 * 1000;

async function createUser(name: string) {
	const { session, user } = await auth.signUp(
		`smore-${name}@example.test`,
		`smore-${name}`,
		`smore-${name}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.41" },
		}),
	};
}

let owner: Awaited<ReturnType<typeof createUser>>;
let other: Awaited<ReturnType<typeof createUser>>;
const ids: Record<string, string> = {};
const states: Record<string, string> = {};

const find = (query: string) =>
	owner.client.issues.search({ workspaceId: WORKSPACE, query, today: TODAY });
const titles = async (query: string) =>
	(await find(query)).map((issue) => issue.title);
const expectItems = async (query: string, names: string[]) =>
	expect((await titles(query)).sort()).toEqual([...names].sort());
const rejects = (query: string, message: string) =>
	expect(find(query)).rejects.toMatchObject({
		code: "BAD_REQUEST",
		message: expect.stringContaining(message),
	});

type Seed = {
	priority?: "none" | "low" | "medium" | "high" | "urgent";
	dueDate?: string;
	estimate?: number;
	state?: string;
	watched?: boolean;
	reporter?: "other";
	createdAt?: number;
};

async function seed(title: string, item: Seed) {
	const issue = await owner.client.issue.create({
		title,
		description: "",
		state: states.Backlog as string,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});
	if (!item.watched) {
		await owner.client.issue.setWatching({
			issueId: issue.id,
			watching: false,
		});
	}
	await sql`
		UPDATE issue SET
			priority = ${item.priority ?? "none"},
			dueDate = ${item.dueDate ?? null},
			estimate = ${item.estimate ?? null},
			state = ${states[item.state ?? "Backlog"] as string},
			createdBy = ${item.reporter === "other" ? other.id : owner.id},
			createdAt = ${item.createdAt ?? at("2026-01-01")}
		WHERE id = ${issue.id}
	`;
	ids[title] = issue.id;
	return issue.id;
}

// Replaces an item's status history with moves at the given times.
async function history(id: string, moves: [string, string, number][]) {
	await eventBus.drain();
	await sql`DELETE FROM activity_logs WHERE entityId = ${id} AND field = 'status'`;
	for (const [from, to, createdAt] of moves) {
		await sql`INSERT INTO activity_logs ${sql({
			id: crypto.randomUUID(),
			workspaceId: WORKSPACE,
			entityType: "issue",
			entityId: id,
			action: "status_changed",
			actorId: owner.id,
			field: "status",
			oldValue: states[from],
			newValue: states[to],
			metadata: JSON.stringify({ field: "status" }),
			createdAt,
		})}`;
	}
}

beforeAll(async () => {
	owner = await createUser("owner");
	other = await createUser("other");
	await owner.client.workspace.create({ name: "Search more" });
	await owner.client.project.create({
		id: PROJECT,
		name: "Search more",
		description: "",
		access: "public",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId: WORKSPACE,
		userId: other.id,
		role: "member",
		createdAt: Date.now(),
	})}`;
	for (const state of await owner.client.states.find({ projectId: PROJECT })) {
		states[state.name] = state.id;
	}
	const cancelled = await owner.client.state.create({
		projectId: PROJECT,
		name: "Won't do",
		color: "#888888",
		group: "cancelled",
	});
	states["Won't do"] = cancelled.id;

	await seed("Watched urgent due soon", {
		priority: "urgent",
		dueDate: "2026-06-20",
		watched: true,
		estimate: 5,
		createdAt: at("2026-06-10"),
	});
	await seed("Watched low due today", {
		priority: "low",
		dueDate: TODAY,
		watched: true,
		estimate: 1,
	});
	await seed("Watched high due next week", {
		priority: "high",
		dueDate: "2026-06-22",
		watched: true,
		state: "In Progress",
	});
	await seed("Watched medium overdue", {
		priority: "medium",
		dueDate: "2026-06-01",
		watched: true,
		estimate: 3,
	});
	await seed("Watched urgent due later", {
		priority: "urgent",
		dueDate: "2026-07-30",
		watched: true,
	});
	await seed("Unwatched urgent due soon", {
		priority: "urgent",
		dueDate: "2026-06-16",
		reporter: "other",
		estimate: 8,
	});
	await seed("Finished last week", { state: "Done", estimate: 2 });
	await seed("Finished long ago", { state: "Done" });
	await seed("Reopened", { state: "Todo" });
	await seed("Dropped", { state: "Won't do" });

	await history(ids["Finished last week"] as string, [
		["Backlog", "In Progress", at("2026-06-01")],
		["In Progress", "Done", at("2026-06-09", 23)],
	]);
	await history(ids["Finished long ago"] as string, [
		["Backlog", "Done", at("2026-03-01")],
	]);
	await history(ids.Reopened as string, [
		["Backlog", "Done", at("2026-06-10")],
		["Done", "Todo", at("2026-06-11")],
	]);

	// Watched high blocks Watched urgent; Finished last week blocks Watched low,
	// but it's done, so that block no longer holds.
	await owner.client.issueRelations.add({
		issueId: ids["Watched high due next week"] as string,
		relatedId: ids["Watched urgent due soon"] as string,
		kind: "blocks",
	});
	await owner.client.issueRelations.add({
		issueId: ids["Finished last week"] as string,
		relatedId: ids["Watched low due today"] as string,
		kind: "blocks",
	});

	await sql`UPDATE issue SET parentId = ${ids["Watched urgent due later"]}
		WHERE id IN ${sql([ids["Watched low due today"], ids["Watched medium overdue"]])}`;

	await owner.client.comments.create({
		issueId: ids.Dropped as string,
		body: "Not needed",
	});
	await sql`INSERT INTO attachment ${sql({
		id: crypto.randomUUID(),
		issueId: ids.Reopened,
		commentId: null,
		uploaderId: owner.id,
		name: "trace.txt",
		size: 3,
		contentType: "text/plain",
		storageKey: `smore-${crypto.randomUUID()}`,
		createdAt: Date.now(),
	})}`;
	await eventBus.drain();
	// Relations, comments and attachments touch updatedAt with the real clock.
	await sql`UPDATE issue SET updatedAt = ${at("2026-01-01")} WHERE projectId = ${PROJECT}`;
	await sql`UPDATE issue SET updatedAt = ${at("2026-06-14")}
		WHERE id = ${ids["Watched urgent due soon"]}`;
});

describe("issues.search more filters", () => {
	test("the ticket's search: what I watch due within a week, highest priority first", async () => {
		expect(await titles("watcher:me due:<=+1w sort:-priority")).toEqual([
			"Watched urgent due soon",
			"Watched high due next week",
			"Watched medium overdue",
			"Watched low due today",
		]);
	});

	test("watcher: and reporter: take me or a member's name", async () => {
		await expectItems("watcher:smore-other", []);
		await expectItems("reporter:smore-other", ["Unwatched urgent due soon"]);
		expect(await titles("reporter:me -watcher:me sort:created")).not.toContain(
			"Unwatched urgent due soon",
		);
		await rejects(
			"watcher:nobody",
			"No member of this workspace is named “nobody”.",
		);
	});

	test("due: takes days and relative days, and leaves out items with no due day", async () => {
		await expectItems("due:today", ["Watched low due today"]);
		await expectItems("due:>=+1d due:<=+1w", [
			"Watched urgent due soon",
			"Watched high due next week",
			"Unwatched urgent due soon",
		]);
		await expectItems("due:<2026-06-02", ["Watched medium overdue"]);
	});

	test("updated: and created: take relative days too", async () => {
		await expectItems("updated:>=-7d", ["Watched urgent due soon"]);
		await expectItems("created:>-1w", ["Watched urgent due soon"]);
	});

	test("estimate: takes a number bound or none", async () => {
		await expectItems("estimate:>=3 estimate:<8", [
			"Watched urgent due soon",
			"Watched medium overdue",
		]);
		await expectItems("estimate:1", ["Watched low due today"]);
		await expectItems("estimate:none is:open priority:urgent", [
			"Watched urgent due later",
		]);
	});

	test("completed: is the day an item last entered a completed state", async () => {
		await expectItems("completed:2026-06-09", ["Finished last week"]);
		await expectItems("completed:>=-1w", ["Finished last week"]);
		await expectItems("completed:<2026-06-01", ["Finished long ago"]);
		await expectItems("completed:>=2026-01-01", [
			"Finished last week",
			"Finished long ago",
		]);
	});

	test("parent: takes a key or none", async () => {
		await expectItems(`parent:${ids["Watched urgent due later"]}`, [
			"Watched low due today",
			"Watched medium overdue",
		]);
		expect(await titles("parent:none")).not.toContain("Watched low due today");
		await rejects("parent:SMO-999", "No work item here has the key “SMO-999”.");
	});

	test("has:attachment and has:comment", async () => {
		await expectItems("has:attachment", ["Reopened"]);
		await expectItems("has:comment", ["Dropped"]);
	});

	test("is:blocked and is:blocking count only blocks between open items", async () => {
		await expectItems("is:blocked", ["Watched urgent due soon"]);
		await expectItems("is:blocking", ["Watched high due next week"]);
	});

	test("state-group: matches a state's group", async () => {
		await expectItems("state-group:cancelled", ["Dropped"]);
		await expectItems("state-group:started OR state-group:unstarted", [
			"Watched high due next week",
			"Reopened",
		]);
	});

	test("sort: orders the whole search, with no due day or estimate last", async () => {
		expect(await titles("sort:due is:open")).toEqual([
			"Watched medium overdue",
			"Watched low due today",
			"Unwatched urgent due soon",
			"Watched urgent due soon",
			"Watched high due next week",
			"Watched urgent due later",
			"Reopened",
		]);
		expect(await titles("estimate:>0 sort:-estimate")).toEqual([
			"Unwatched urgent due soon",
			"Watched urgent due soon",
			"Watched medium overdue",
			"Finished last week",
			"Watched low due today",
		]);
		expect(await titles("Watched sort:-due")).toEqual([
			"Watched urgent due later",
			"Watched high due next week",
			"Watched urgent due soon",
			"Unwatched urgent due soon",
			"Watched low due today",
			"Watched medium overdue",
		]);
	});

	test("a sort alone lists everything in that order", async () => {
		const found = await titles("sort:-created");
		expect(found[0]).toBe("Watched urgent due soon");
		expect(found).toHaveLength(10);
	});

	test("reports a sort in a group, two sorts and an unknown field", async () => {
		await rejects("(type:bug sort:due)", "Put sort: outside parentheses");
		await rejects("sort:due sort:rank", "Sort by one field");
		await rejects("sort:title", "sort:title isn't one of");
	});
});
