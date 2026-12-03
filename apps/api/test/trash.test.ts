import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { purgeTrash, TRASH_DAYS } = await import("../src/lib/trash");
const { attachmentsPath } = await import("../src/lib/attachments");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "trash_tests";
const PROJECT = "TRS";
const DAY_MS = 24 * 60 * 60 * 1000;

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`trash-${name}-${userCount}@example.test`,
		name,
		`trash-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		displayName: user.displayName,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.9" },
		}),
	};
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

let admin: User;
let member: User;
let guest: User;
let stateId: string;

const create = (title: string, extra: { parentId?: string } = {}) =>
	member.client.issue.create({
		title,
		description: "",
		state: stateId,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
		...extra,
	});

const boardIds = async () =>
	(await member.client.issues.find({ projectId: PROJECT })).items.map(
		(item) => item.id,
	);

const trashIds = async () =>
	(await member.client.issue.findTrashed({ projectId: PROJECT })).items.map(
		(item) => item.id,
	);

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	guest = await createUser("guest");
	await admin.client.workspace.create({ name: "Trash tests" });
	await admin.client.project.create({
		id: PROJECT,
		name: "Trash",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	for (const user of [member, guest]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(PROJECT, member.id, "member");
	await addMember(PROJECT, guest.id, "guest");
	const [state] = await admin.client.states.find({ projectId: PROJECT });
	if (!state) throw new Error("The project has no states");
	stateId = state.id;
});

describe("the trash", () => {
	test("a deleted item leaves the board, search and its page, and shows in the trash", async () => {
		const item = await create("Searchable goner");
		await member.client.issue.delete({ id: item.id });

		expect(await boardIds()).not.toContain(item.id);
		await expectCode(
			member.client.issue.find({ issueId: item.id }),
			"NOT_FOUND",
		);
		const found = await member.client.issues.search({
			workspaceId: WORKSPACE,
			query: "Searchable goner",
		});
		expect(found.map((row) => row.id)).not.toContain(item.id);
		await expectCode(
			member.client.issue.update({ id: item.id, title: "Edited" }),
			"NOT_FOUND",
		);

		const trash = await member.client.issue.findTrashed({ projectId: PROJECT });
		const row = trash.items.find((entry) => entry.id === item.id);
		expect(row).toMatchObject({
			title: "Searchable goner",
			deletedByName: member.displayName,
		});
		expect(row?.purgeAt).toBe((row?.deletedAt ?? 0) + TRASH_DAYS * DAY_MS);
	});

	test("restoring brings an item back with its comments, links and files", async () => {
		const item = await create("Comeback");
		await member.client.comments.create({
			issueId: item.id,
			body: "Still here",
		});
		await member.client.links.create({
			issueId: item.id,
			url: "https://example.com",
		});
		const storageKey = "trash-test-file";
		await sql`INSERT INTO attachment ${sql({
			id: crypto.randomUUID(),
			issueId: item.id,
			commentId: null,
			uploaderId: member.id,
			name: "notes.txt",
			size: 1,
			contentType: "text/plain",
			storageKey,
			createdAt: Date.now(),
		})}`;

		await member.client.issue.delete({ id: item.id });
		const restored = await member.client.issue.restore({ id: item.id });

		expect(restored).toMatchObject({ id: item.id, deletedAt: null });
		expect(await boardIds()).toContain(item.id);
		expect(await trashIds()).not.toContain(item.id);
		const comments = await member.client.comments.find({ issueId: item.id });
		expect(comments.items.map((comment) => comment.body)).toEqual([
			"Still here",
		]);
		expect(await member.client.links.find({ issueId: item.id })).toHaveLength(
			1,
		);
		expect(
			await member.client.attachments.find({ issueId: item.id }),
		).toHaveLength(1);
	});

	test("restoring logs it on the item", async () => {
		const item = await create("Logged");
		await member.client.issue.delete({ id: item.id });
		await member.client.issue.restore({ id: item.id });
		const rows = await sql`
			SELECT action FROM activity_logs
			WHERE entityType = 'issue' AND entityId = ${item.id}
			ORDER BY rowid
		`;
		expect(rows.map((row: { action: string }) => row.action)).toEqual([
			"created",
			"issue.deleted",
			"issue.restored",
		]);
	});

	test("bulk delete puts every item in the trash", async () => {
		const a = await create("Bulk one");
		const b = await create("Bulk two");
		await member.client.issues.bulkDelete({
			projectId: PROJECT,
			ids: [a.id, b.id],
		});
		const board = await boardIds();
		expect(board).not.toContain(a.id);
		expect(board).not.toContain(b.id);
		expect(await trashIds()).toEqual(expect.arrayContaining([a.id, b.id]));
		await member.client.issue.restore({ id: b.id });
		expect(await boardIds()).toContain(b.id);
	});

	test("a sub-item comes back under its parent, or on top when the parent is gone", async () => {
		const parent = await create("Parent");
		const child = await create("Child", { parentId: parent.id });
		await member.client.issue.delete({ id: child.id });
		await member.client.issue.restore({ id: child.id });
		expect(
			(await member.client.issue.find({ issueId: child.id })).parentId,
		).toBe(parent.id);

		await member.client.issues.bulkDelete({
			projectId: PROJECT,
			ids: [parent.id, child.id],
		});
		await member.client.issue.restore({ id: child.id });
		expect(
			(await member.client.issue.find({ issueId: child.id })).parentId,
		).toBeNull();
	});

	test("undoing a bulk delete brings a parent and its sub-item back together", async () => {
		const parent = await create("Bulk parent");
		const child = await create("Bulk child", { parentId: parent.id });
		const ids = [child.id, parent.id];
		await member.client.issues.bulkDelete({ projectId: PROJECT, ids });
		expect(
			await member.client.issues.bulkRestore({ projectId: PROJECT, ids }),
		).toEqual({ restored: 2 });
		expect(
			(await member.client.issue.find({ issueId: child.id })).parentId,
		).toBe(parent.id);
		await expectCode(
			member.client.issues.bulkRestore({ projectId: PROJECT, ids }),
			"NOT_FOUND",
		);
	});

	test("a deleted parent's sub-items stay on the board, as top-level items", async () => {
		const parent = await create("Deleted parent");
		const child = await create("Left child", { parentId: parent.id });
		await member.client.issue.delete({ id: parent.id });
		expect(
			(await member.client.issue.find({ issueId: child.id })).parentId,
		).toBeNull();
		expect(
			await member.client.issues.findChildren({ issueId: child.id }),
		).toEqual([]);
	});

	test("guests can't see the trash or restore from it", async () => {
		const item = await create("Guarded");
		await member.client.issue.delete({ id: item.id });
		await expectCode(
			guest.client.issue.findTrashed({ projectId: PROJECT }),
			"FORBIDDEN",
		);
		await expectCode(guest.client.issue.restore({ id: item.id }), "FORBIDDEN");
	});

	test("only a deleted item can be restored", async () => {
		const item = await create("Never deleted");
		await expectCode(member.client.issue.restore({ id: item.id }), "NOT_FOUND");
		await expectCode(
			member.client.issue.restore({ id: "TRS-99999" }),
			"NOT_FOUND",
		);
	});

	test("items stay in the trash for 30 days, then go for good", async () => {
		const item = await create("Expiring");
		await member.client.issue.delete({ id: item.id });

		await purgeTrash(Date.now() + (TRASH_DAYS - 1) * DAY_MS);
		expect(await trashIds()).toContain(item.id);

		await purgeTrash(Date.now() + (TRASH_DAYS + 1) * DAY_MS);
		expect(await trashIds()).not.toContain(item.id);
		expect(await sql`SELECT id FROM issue WHERE id = ${item.id}`).toHaveLength(
			0,
		);
		await expectCode(member.client.issue.restore({ id: item.id }), "NOT_FOUND");
	});

	test("a project admin deletes an item for good at once, with its comments and files", async () => {
		const item = await create("Leaked secret");
		const comment = await member.client.comments.create({
			issueId: item.id,
			body: "token=hunter2",
		});
		const storageKey = crypto.randomUUID();
		mkdirSync(attachmentsPath(), { recursive: true });
		const onDisk = path.join(attachmentsPath(), storageKey);
		writeFileSync(onDisk, "secret");
		await sql`INSERT INTO attachment ${sql({
			id: crypto.randomUUID(),
			issueId: item.id,
			commentId: null,
			uploaderId: member.id,
			name: "secret.txt",
			size: 6,
			contentType: "text/plain",
			storageKey,
			createdAt: Date.now(),
		})}`;
		await member.client.issue.delete({ id: item.id });

		expect(await admin.client.issue.purge({ id: item.id })).toEqual({
			id: item.id,
		});
		expect(existsSync(onDisk)).toBe(false);
		expect(await trashIds()).not.toContain(item.id);
		expect(await sql`SELECT id FROM issue WHERE id = ${item.id}`).toHaveLength(
			0,
		);
		expect(
			await sql`SELECT id FROM comment WHERE id = ${comment.id}`,
		).toHaveLength(0);
		expect(
			await sql`SELECT id FROM attachment WHERE storageKey = ${storageKey}`,
		).toHaveLength(0);
		await expectCode(member.client.issue.restore({ id: item.id }), "NOT_FOUND");
	});

	test("only project admins delete for good, and only from the trash", async () => {
		const item = await create("Kept for now");
		await expectCode(admin.client.issue.purge({ id: item.id }), "NOT_FOUND");
		await member.client.issue.delete({ id: item.id });
		await expectCode(member.client.issue.purge({ id: item.id }), "FORBIDDEN");
		await expectCode(guest.client.issue.purge({ id: item.id }), "FORBIDDEN");
		expect(await trashIds()).toContain(item.id);
		await expectCode(
			admin.client.issue.purge({ id: "TRS-99999" }),
			"NOT_FOUND",
		);
	});
});
