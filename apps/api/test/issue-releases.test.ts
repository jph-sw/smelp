import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { eventBus } = await import("@smelp/events");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "item_release_tests";
const PROJECT = "IRA";
const OTHER_PROJECT = "IRB";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`ir-${name}-${userCount}@example.test`,
		name,
		`ir-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.25" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
const defaultState: Record<string, string> = {};

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

const release = (projectId: string, name: string) =>
	admin.client.releases.create({ projectId, name });

const createItem = (
	user: User,
	fields: {
		title?: string;
		type?: "task" | "bug";
		fixReleaseIds?: string[];
		affectsReleaseIds?: string[];
	} = {},
	projectId = PROJECT,
) =>
	user.client.issue.create({
		title: fields.title ?? "Release item",
		description: "",
		state: defaultState[projectId] as string,
		type: fields.type,
		fixReleaseIds: fields.fixReleaseIds,
		affectsReleaseIds: fields.affectsReleaseIds,
		workspaceId: WORKSPACE,
		projectId,
	});

// Events are saved a moment after the request returns, so wait for them.
async function releaseActivity(issueId: string) {
	await eventBus.drain();
	return (await sql`
		SELECT action, field, oldValue, newValue,
			json_extract(metadata, '$.reason') AS reason
		FROM activity_logs
		WHERE entityType = 'issue' AND entityId = ${issueId}
			AND action IN ('issue.release_added', 'issue.release_removed')
		ORDER BY createdAt, rowid
	`) as {
		action: string;
		field: string;
		oldValue: string | null;
		newValue: string | null;
		reason: string | null;
	}[];
}

beforeAll(async () => {
	admin = await createUser("Wendeline");
	member = await createUser("Corvin");

	await admin.client.workspace.create({ name: "Item release tests" });
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const [state] = (await sql`
			SELECT id FROM state WHERE projectId = ${id} AND isDefault = 1
		`) as { id: string }[];
		defaultState[id] = state?.id as string;
	}
	await addMember(WORKSPACE, member.id, "member");
	await addMember(PROJECT, member.id, "member");
	await addMember(OTHER_PROJECT, member.id, "member");
});

describe("setting releases on a work item", () => {
	test("a member sets fix and affected releases, and the item and the list return them", async () => {
		const r1 = await release(PROJECT, "1.0");
		const r2 = await release(PROJECT, "1.1");
		const item = await createItem(member, {
			type: "bug",
			fixReleaseIds: [r2.id],
			affectsReleaseIds: [r1.id],
		});
		expect(item).toMatchObject({
			fixReleaseIds: [r2.id],
			affectsReleaseIds: [r1.id],
		});

		const updated = await member.client.issue.update({
			id: item.id,
			fixReleaseIds: [r2.id, r1.id],
		});
		// Lists come in the project's release order, and a list left out stays.
		expect(updated.fixReleaseIds).toEqual([r1.id, r2.id]);
		expect(updated.affectsReleaseIds).toEqual([r1.id]);

		const found = await member.client.issue.find({ issueId: item.id });
		expect(found.fixReleaseIds).toEqual([r1.id, r2.id]);
		const { items } = await member.client.issues.find({ projectId: PROJECT });
		expect(items.find((each) => each.id === item.id)).toMatchObject({
			fixReleaseIds: [r1.id, r2.id],
			affectsReleaseIds: [r1.id],
		});

		await member.client.issue.update({
			id: item.id,
			fixReleaseIds: [],
			affectsReleaseIds: [r1.id],
		});
		expect(await releaseActivity(item.id)).toEqual([
			{
				action: "issue.release_added",
				field: "fixRelease",
				oldValue: null,
				newValue: "1.1",
				reason: null,
			},
			{
				action: "issue.release_added",
				field: "affectsRelease",
				oldValue: null,
				newValue: "1.0",
				reason: null,
			},
			{
				action: "issue.release_added",
				field: "fixRelease",
				oldValue: null,
				newValue: "1.0",
				reason: null,
			},
			{
				action: "issue.release_removed",
				field: "fixRelease",
				oldValue: "1.0",
				newValue: null,
				reason: null,
			},
			{
				action: "issue.release_removed",
				field: "fixRelease",
				oldValue: "1.1",
				newValue: null,
				reason: null,
			},
		]);
	});

	test("a release of another project is refused", async () => {
		const theirs = await release(OTHER_PROJECT, "elsewhere");
		await expectCode(
			createItem(member, { fixReleaseIds: [theirs.id] }),
			"BAD_REQUEST",
		);
		const item = await createItem(member);
		await expectCode(
			member.client.issue.update({ id: item.id, fixReleaseIds: [theirs.id] }),
			"BAD_REQUEST",
		);
		await expectCode(
			member.client.issue.update({ id: item.id, fixReleaseIds: ["missing"] }),
			"BAD_REQUEST",
		);
	});

	test("a release-only change marks the item updated", async () => {
		const r = await release(PROJECT, "touch");
		const item = await createItem(member);
		await sql`UPDATE issue SET updatedAt = 1 WHERE id = ${item.id}`;
		const updated = await member.client.issue.update({
			id: item.id,
			fixReleaseIds: [r.id],
		});
		expect(updated.updatedAt).toBeGreaterThan(1);
		expect(updated.updatedBy).toBe(member.id);
	});
});

describe("duplicating and moving", () => {
	test("a copy keeps the item's releases", async () => {
		const r = await release(PROJECT, "dup");
		const item = await createItem(member, {
			type: "bug",
			fixReleaseIds: [r.id],
			affectsReleaseIds: [r.id],
		});
		const copy = await member.client.issue.duplicate({ id: item.id });
		const found = await member.client.issue.find({ issueId: copy.id });
		expect(found.fixReleaseIds).toEqual([r.id]);
		expect(found.affectsReleaseIds).toEqual([r.id]);
		expect((await releaseActivity(copy.id)).map((row) => row.newValue)).toEqual(
			["dup", "dup"],
		);
	});

	test("a move keeps releases whose name the target has and notes the ones it drops", async () => {
		const shared = await release(PROJECT, "Shared");
		const lonely = await release(PROJECT, "Lonely");
		const target = await release(OTHER_PROJECT, "shared");
		const item = await createItem(member, {
			type: "bug",
			fixReleaseIds: [shared.id, lonely.id],
			affectsReleaseIds: [lonely.id],
		});
		const moved = await member.client.issue.move({
			id: item.id,
			projectId: OTHER_PROJECT,
		});
		expect(moved.fixReleaseIds).toEqual([target.id]);
		expect(moved.affectsReleaseIds).toEqual([]);
		const dropped = (await releaseActivity(moved.id)).filter(
			(row) => row.reason === "moved",
		);
		expect(dropped).toEqual([
			{
				action: "issue.release_removed",
				field: "affectsRelease",
				oldValue: "Lonely",
				newValue: null,
				reason: "moved",
			},
			{
				action: "issue.release_removed",
				field: "fixRelease",
				oldValue: "Lonely",
				newValue: null,
				reason: "moved",
			},
		]);
	});
});

describe("deleting a release", () => {
	test("takes it off its items, with a timeline entry on each", async () => {
		const doomed = await release(PROJECT, "Doomed");
		const kept = await release(PROJECT, "Kept");
		const a = await createItem(member, {
			type: "bug",
			fixReleaseIds: [doomed.id, kept.id],
			affectsReleaseIds: [doomed.id],
		});
		const b = await createItem(member, { fixReleaseIds: [doomed.id] });
		await admin.client.releases.delete({ id: doomed.id });

		const found = await member.client.issue.find({ issueId: a.id });
		expect(found.fixReleaseIds).toEqual([kept.id]);
		expect(found.affectsReleaseIds).toEqual([]);
		const deletions = async (id: string) =>
			(await releaseActivity(id)).filter((row) => row.reason === "deleted");
		expect((await deletions(a.id)).map((row) => row.field)).toEqual([
			"affectsRelease",
			"fixRelease",
		]);
		expect(await deletions(b.id)).toEqual([
			{
				action: "issue.release_removed",
				field: "fixRelease",
				oldValue: "Doomed",
				newValue: null,
				reason: "deleted",
			},
		]);
	});
});

describe("searching by release", () => {
	test("release:, release:none and affects: find the right items", async () => {
		const r24 = await release(PROJECT, "2.4");
		const r23 = await release(PROJECT, "2.3");
		const fixed = await createItem(member, {
			title: "Fixed in two four",
			fixReleaseIds: [r24.id],
		});
		const found = await createItem(member, {
			title: "Found in two three",
			type: "bug",
			affectsReleaseIds: [r23.id],
		});
		const search = async (query: string) =>
			(
				await member.client.issues.search({
					workspaceId: WORKSPACE,
					projectId: PROJECT,
					query,
				})
			).map((hit) => hit.id);

		expect(await search('release:"2.4"')).toEqual([fixed.id]);
		expect(await search("affects:2.3")).toEqual([found.id]);
		expect(await search("release:none affects:2.3")).toEqual([found.id]);
		expect(await search('release:none "two four"')).toEqual([]);
		expect(await search("-release:2.4 two")).toEqual([found.id]);
		await expectCode(search("release:9.9"), "BAD_REQUEST");
	});
});
