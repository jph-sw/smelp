import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB, Utils } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");
const { attachmentsPath, uploadAttachment } = await import(
	"../src/lib/attachments"
);

const sql = new DB().sqlite;
const auth = new Auth();
const Logger = Object.getPrototypeOf(new Utils().logger);

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const handle = `workspace-delete-${name}-${userCount}`;
	const { session, user } = await auth.signUp(
		`${handle}@example.test`,
		handle,
		handle,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		sessionId: session.authSession.id,
		headers,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.12" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

const anonymous = createRouterClient(router, {
	context: { headers: new Headers(), ip: "198.51.100.12" },
});

async function count(query: Promise<{ count: number }[]>) {
	return (await query)[0]?.count;
}

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

// Sends what the web app sends: a multipart body with its size and the upload header.
async function upload(user: User, issueId: string, content: string) {
	const boundary = "----smelp-test-boundary";
	const body = await new Blob([
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="notes.txt"\r\nContent-Type: text/plain\r\n\r\n`,
		content,
		`\r\n--${boundary}--\r\n`,
	]).arrayBuffer();
	const headers = new Headers(user.headers);
	headers.set("content-type", `multipart/form-data; boundary=${boundary}`);
	headers.set("content-length", String(body.byteLength));
	headers.set("x-smelp-upload", "1");
	const response = await uploadAttachment(
		new Request(`http://localhost/api/attachments?issueId=${issueId}`, {
			method: "POST",
			headers,
			body,
		}),
		"198.51.100.33",
	);
	expect(response.status).toBe(201);
	const { id } = (await response.json()) as { id: string };
	const [row] = (await sql`
		SELECT storageKey FROM attachment WHERE id = ${id}
	`) as { storageKey: string }[];
	if (!row) throw new Error("Expected an attachment row");
	return path.join(attachmentsPath(), row.storageKey);
}

let workspaceCount = 0;
// A workspace with a project, a work item with a comment and an attachment, a
// member and an open invite, so a delete has something of each kind to remove.
async function seedWorkspace() {
	workspaceCount += 1;
	const owner = await createUser("owner");
	const member = await createUser("member");
	const workspace = await owner.client.workspace.create({
		name: `Doomed ${workspaceCount}`,
	});
	const projectId = `DOOM${workspaceCount}`;
	await owner.client.project.create({
		id: projectId,
		name: "Doomed project",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: workspace.id,
	});
	await addMember(workspace.spaceId, member.id, "member");
	const [state] = await owner.client.states.find({ projectId });
	if (!state) throw new Error("Expected a state");
	const issue = await owner.client.issue.create({
		title: "Goes with the workspace",
		description: "",
		projectId,
		state: state.id,
		workspaceId: workspace.id,
	});
	await owner.client.comments.create({ issueId: issue.id, body: "Bye" });
	const file = await upload(owner, issue.id, "goodbye");
	await owner.client.workspaceInvites.create({
		workspaceId: workspace.id,
		role: "member",
	});
	return {
		owner,
		member,
		workspaceId: workspace.id,
		spaceId: workspace.spaceId,
		projectId,
		issueId: issue.id,
		file,
	};
}
type Seeded = Awaited<ReturnType<typeof seedWorkspace>>;

async function expectUntouched(seeded: Seeded) {
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM workspace WHERE id = ${seeded.workspaceId}`,
		),
	).toBe(1);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM issue WHERE id = ${seeded.issueId}`,
		),
	).toBe(1);
	expect(existsSync(seeded.file)).toBe(true);
}

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore();
});

test("deleting a workspace removes it and its projects without logging an error", async () => {
	const seeded = await seedWorkspace();
	const error = spyOn(Logger, "error");
	const fatal = spyOn(Logger, "fatal");
	spies.push(error, fatal);

	expect(
		await seeded.owner.client.workspace.delete({
			workspaceId: seeded.workspaceId,
		}),
	).toEqual({ success: true });
	// Listeners write after the call returns, so let them finish (or fail).
	await eventBus.drain();

	expect(error).not.toHaveBeenCalled();
	expect(fatal).not.toHaveBeenCalled();
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM workspace WHERE id = ${seeded.workspaceId}`,
		),
	).toBe(0);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM auth_space WHERE id IN (${seeded.spaceId}, ${seeded.projectId})`,
		),
	).toBe(0);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM activity_logs WHERE workspaceId = ${seeded.workspaceId}`,
		),
	).toBe(0);
});

test("deleting a workspace removes its work, members, invites and attachment files", async () => {
	const seeded = await seedWorkspace();

	await seeded.owner.client.workspace.delete({
		workspaceId: seeded.workspaceId,
	});

	const spaces = [seeded.spaceId, seeded.projectId];
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM project WHERE workspaceId = ${seeded.workspaceId}`,
		),
	).toBe(0);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM issue WHERE id = ${seeded.issueId}`,
		),
	).toBe(0);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM comment WHERE issueId = ${seeded.issueId}`,
		),
	).toBe(0);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM attachment WHERE issueId = ${seeded.issueId}`,
		),
	).toBe(0);
	expect(existsSync(seeded.file)).toBe(false);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM auth_space_member WHERE spaceId IN ${sql(spaces)}`,
		),
	).toBe(0);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM auth_space_invite WHERE spaceId IN ${sql(spaces)}`,
		),
	).toBe(0);
});

test("deleting a workspace keeps its people's accounts and sessions", async () => {
	const seeded = await seedWorkspace();

	await seeded.owner.client.workspace.delete({
		workspaceId: seeded.workspaceId,
	});

	for (const user of [seeded.owner, seeded.member]) {
		expect(
			await count(
				sql`SELECT COUNT(*) AS count FROM auth_session WHERE id = ${user.sessionId}`,
			),
		).toBe(1);
		expect((await user.client.auth.me()).user.id).toBe(user.id);
		expect(await user.client.workspaces.find()).not.toContainEqual(
			expect.objectContaining({ id: seeded.workspaceId }),
		);
	}
});

test("deleting a workspace leaves other workspaces alone", async () => {
	const doomed = await seedWorkspace();
	const kept = await seedWorkspace();

	await doomed.owner.client.workspace.delete({
		workspaceId: doomed.workspaceId,
	});

	await expectUntouched(kept);
});

test("a workspace member who isn't an admin can't delete it", async () => {
	const seeded = await seedWorkspace();

	await expect(
		seeded.member.client.workspace.delete({ workspaceId: seeded.workspaceId }),
	).rejects.toMatchObject({ code: "FORBIDDEN" });
	await expectUntouched(seeded);
});

test("someone outside the workspace can't delete it", async () => {
	const seeded = await seedWorkspace();
	const outsider = await createUser("outsider");

	await expect(
		outsider.client.workspace.delete({ workspaceId: seeded.workspaceId }),
	).rejects.toMatchObject({ code: "NOT_FOUND" });
	await expectUntouched(seeded);
});

test("deleting a workspace needs a signed-in user", async () => {
	const seeded = await seedWorkspace();

	await expect(
		anonymous.workspace.delete({ workspaceId: seeded.workspaceId }),
	).rejects.toMatchObject({ code: "UNAUTHORIZED" });
	await expectUntouched(seeded);
});

test("deleting a workspace that doesn't exist is not found", async () => {
	const user = await createUser("lost");

	await expect(
		user.client.workspace.delete({ workspaceId: "no-such-workspace" }),
	).rejects.toMatchObject({ code: "NOT_FOUND" });
});
