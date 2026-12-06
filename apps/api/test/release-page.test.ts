import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { eventBus } = await import("@smelp/events");
const { router } = await import("../src/router");
const { releaseNotesFileName, releaseNotesMarkdown } = await import(
	"../src/lib/release-notes"
);

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "release_page_tests";
const PROJECT = "RPA";
const OTHER_PROJECT = "RPB";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`rp-${name}-${userCount}@example.test`,
		name,
		`rp-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
		host: "smelp.example.test",
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.26" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
const stateOf: Record<string, Record<string, string>> = {};

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

const release = (name: string, projectId = PROJECT) =>
	admin.client.releases.create({ projectId, name });

const createItem = (fields: {
	title: string;
	group: string;
	type?: "task" | "bug" | "story" | "epic";
	estimate?: number;
	fixReleaseIds?: string[];
}) =>
	member.client.issue.create({
		title: fields.title,
		description: "",
		state: stateOf[PROJECT]?.[fields.group] as string,
		type: fields.type,
		estimate: fields.estimate,
		fixReleaseIds: fields.fixReleaseIds,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});

beforeAll(async () => {
	admin = await createUser("Ysolde");
	member = await createUser("Fennick");

	await admin.client.workspace.create({ name: "Release page tests" });
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		await admin.client.state.create({
			projectId: id,
			name: "Won't do",
			color: "#999999",
			group: "cancelled",
		});
		const states = await admin.client.states.find({ projectId: id });
		stateOf[id] = {};
		for (const state of states) {
			stateOf[id][state.group] ??= state.id;
		}
	}
	await addMember(WORKSPACE, member.id, "member");
	await addMember(PROJECT, member.id, "member");
});

describe("a release's page", () => {
	test("counts its fix items by state group and totals their points", async () => {
		const r = await release("2.0");
		const other = await release("2.1");
		await createItem({
			title: "Done",
			group: "completed",
			estimate: 3,
			fixReleaseIds: [r.id],
		});
		await createItem({
			title: "Started",
			group: "started",
			estimate: 5,
			fixReleaseIds: [r.id],
		});
		await createItem({
			title: "Later",
			group: "unstarted",
			fixReleaseIds: [r.id],
		});
		await createItem({
			title: "Dropped",
			group: "cancelled",
			estimate: 13,
			fixReleaseIds: [r.id],
		});
		await createItem({
			title: "Elsewhere",
			group: "completed",
			fixReleaseIds: [other.id],
		});
		const trashed = await createItem({
			title: "Trashed",
			group: "completed",
			estimate: 100,
			fixReleaseIds: [r.id],
		});
		await member.client.issue.delete({ id: trashed.id });

		const found = await member.client.releases.get({ id: r.id });
		expect(found).toMatchObject({ id: r.id, name: "2.0", projectId: PROJECT });
		expect(found.progress).toEqual({
			total: 4,
			done: 1,
			inProgress: 1,
			notStarted: 1,
			cancelled: 1,
			points: { total: 8, done: 3 },
		});
	});

	test("an empty release has zero progress", async () => {
		const r = await release("Empty");
		const found = await member.client.releases.get({ id: r.id });
		expect(found.progress).toEqual({
			total: 0,
			done: 0,
			inProgress: 0,
			notStarted: 0,
			cancelled: 0,
			points: { total: 0, done: 0 },
		});
	});

	test("a missing release is NOT_FOUND", async () => {
		await expectCode(member.client.releases.get({ id: "nope" }), "NOT_FOUND");
		await expectCode(member.client.releases.notes({ id: "nope" }), "NOT_FOUND");
	});
});

describe("release notes", () => {
	test("name each completed item, grouped by type, with its key linked", async () => {
		const r = await release("3.0");
		const story = await createItem({
			title: "Sign in with *passkeys*",
			group: "completed",
			type: "story",
			fixReleaseIds: [r.id],
		});
		const bug = await createItem({
			title: "Crash on save",
			group: "completed",
			type: "bug",
			fixReleaseIds: [r.id],
		});
		const task = await createItem({
			title: "Bump deps",
			group: "completed",
			type: "task",
			fixReleaseIds: [r.id],
		});
		const epic = await createItem({
			title: "Auth overhaul",
			group: "completed",
			type: "epic",
			fixReleaseIds: [r.id],
		});
		const open = await createItem({
			title: "Still open",
			group: "started",
			type: "bug",
			fixReleaseIds: [r.id],
		});
		const cancelled = await createItem({
			title: "Never shipped",
			group: "cancelled",
			type: "story",
			fixReleaseIds: [r.id],
		});

		const notes = await member.client.releases.notes({ id: r.id });
		const url = (key: string) =>
			`http://smelp.example.test/${WORKSPACE}/browse/${key}`;
		expect(notes.fileName).toBe("release-notes-3.0.md");
		expect(notes.itemCount).toBe(4);
		expect(notes.markdown).toBe(
			[
				"# 3.0",
				"",
				"## Stories",
				"",
				`- [${story.id}](${url(story.id)}) Sign in with \\*passkeys\\*`,
				"",
				"## Bugs",
				"",
				`- [${bug.id}](${url(bug.id)}) Crash on save`,
				"",
				"## Tasks",
				"",
				`- [${task.id}](${url(task.id)}) Bump deps`,
				"",
				"## Other",
				"",
				`- [${epic.id}](${url(epic.id)}) Auth overhaul`,
				"",
			].join("\n"),
		);
		expect(notes.markdown).not.toContain(open.id);
		expect(notes.markdown).not.toContain(cancelled.id);
	});

	test("say so when nothing is completed, and carry the date and description", () => {
		const markdown = releaseNotesMarkdown(
			{
				id: "x",
				name: "4.0",
				description: "The big one.",
				releaseDate: "2026-12-24",
				status: "released",
			},
			[],
			"https://example.test",
		);
		expect(markdown).toBe(
			"# 4.0\n\nReleased 2026-12-24\n\nThe big one.\n\nNo completed work items yet.\n",
		);
		expect(releaseNotesFileName("Winter / 2026")).toBe(
			"release-notes-winter-2026.md",
		);
		expect(releaseNotesFileName("???")).toBe("release-notes-release.md");
	});
});

describe("marking a release released with open items", () => {
	test("moves the open items' fix release to another unreleased release", async () => {
		const shipping = await release("5.0");
		const next = await release("5.1");
		const done = await createItem({
			title: "Shipped",
			group: "completed",
			fixReleaseIds: [shipping.id],
		});
		const started = await createItem({
			title: "Half done",
			group: "started",
			fixReleaseIds: [shipping.id],
		});
		const both = await createItem({
			title: "Already in next",
			group: "unstarted",
			fixReleaseIds: [shipping.id, next.id],
		});
		const dropped = await createItem({
			title: "Won't ship",
			group: "cancelled",
			fixReleaseIds: [shipping.id],
		});

		const marked = await admin.client.releases.markReleased({
			id: shipping.id,
			releaseDate: "2026-12-01",
			moveOpenTo: next.id,
		});
		expect(marked).toMatchObject({
			status: "released",
			releaseDate: "2026-12-01",
		});

		const fix = async (id: string) =>
			(await member.client.issue.find({ issueId: id })).fixReleaseIds;
		expect(await fix(done.id)).toEqual([shipping.id]);
		expect(await fix(started.id)).toEqual([next.id]);
		expect(await fix(both.id)).toEqual([next.id]);
		expect(await fix(dropped.id)).toEqual([shipping.id]);

		await eventBus.drain();
		const log = (await sql`
			SELECT action, oldValue, newValue FROM activity_logs
			WHERE entityType = 'issue' AND entityId = ${started.id}
				AND action IN ('issue.release_added', 'issue.release_removed')
			ORDER BY createdAt, rowid
		`) as {
			action: string;
			oldValue: string | null;
			newValue: string | null;
		}[];
		expect(log.slice(-2)).toEqual([
			{ action: "issue.release_removed", oldValue: "5.0", newValue: null },
			{ action: "issue.release_added", oldValue: null, newValue: "5.1" },
		]);
	});

	test("leaves the open items when no target is given", async () => {
		const r = await release("6.0");
		const open = await createItem({
			title: "Left behind",
			group: "started",
			fixReleaseIds: [r.id],
		});
		await admin.client.releases.markReleased({ id: r.id });
		expect(
			(await member.client.issue.find({ issueId: open.id })).fixReleaseIds,
		).toEqual([r.id]);
	});

	test("refuses a target that is released, the same release or another project's", async () => {
		const r = await release("7.0");
		const shipped = await release("7.1");
		await admin.client.releases.markReleased({ id: shipped.id });
		const foreign = await release("7.2", OTHER_PROJECT);
		for (const moveOpenTo of [shipped.id, r.id, foreign.id, "nope"]) {
			await expectCode(
				admin.client.releases.markReleased({ id: r.id, moveOpenTo }),
				"BAD_REQUEST",
			);
		}
		const after = await member.client.releases.get({ id: r.id });
		expect(after.status).toBe("unreleased");
	});

	test("a member can't mark a release released", async () => {
		const r = await release("8.0");
		const next = await release("8.1");
		await expectCode(
			member.client.releases.markReleased({ id: r.id, moveOpenTo: next.id }),
			"FORBIDDEN",
		);
	});
});
