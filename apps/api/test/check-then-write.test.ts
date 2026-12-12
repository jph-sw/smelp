import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB, databasePath } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");

const auth = new Auth();
const sql = new DB().sqlite;

async function createUser(name: string) {
	const { user, session } = await auth.signUp(
		`ctw-${name}@example.test`,
		name,
		`ctw-${name}`,
		"correct-horse-battery",
	);
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: {
				headers: new Headers({
					cookie: `auth_session=${session.authSessionToken}`,
				}),
				ip: "198.18.5.1",
			},
		}),
	};
}

type Statement = [string, ...unknown[]];

// Another process takes the write lock, waits until this process's request has run
// its checks and is waiting for the lock, then makes its own change and commits.
// A request that checked outside its write transaction then writes against what it
// saw before that change.
async function whileAnotherProcessWrites<T>(
	statements: Statement[],
	request: () => Promise<T>,
) {
	const other = Bun.spawn(
		[
			"bun",
			"-e",
			`const {Database}=require("bun:sqlite");
			const d=new Database(${JSON.stringify(databasePath())});
			d.run("PRAGMA busy_timeout = 10000");
			d.run("BEGIN IMMEDIATE");console.log("locked");
			await Bun.sleep(400);
			for (const [q,...p] of ${JSON.stringify(statements)}) d.query(q).run(...p);
			d.run("COMMIT");d.close();`,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	await other.stdout.getReader().read();
	const result = await request().then(
		(value) => ({ value, error: undefined }),
		(error: unknown) => ({ value: undefined, error }),
	);
	if ((await other.exited) !== 0) {
		throw new Error(await new Response(other.stderr).text());
	}
	return result;
}

const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

let owner: Awaited<ReturnType<typeof createUser>>;
let workspaceId: string;
let workspaceSpaceId: string;
let projectSpaceId: string;
const projectId = "CTW";

async function addToWorkspace(
	user: Awaited<ReturnType<typeof createUser>>,
	role: "member" | "admin",
) {
	const { token } = await owner.client.workspaceInvites.create({
		workspaceId,
		role,
	});
	await user.client.workspaceInvites.accept({ token });
}

async function newState(name: string) {
	return await owner.client.state.create({
		projectId,
		name,
		color: "#000000",
		group: "started",
	});
}

beforeAll(async () => {
	owner = await createUser("owner");
	({ id: workspaceId } = await owner.client.workspace.create({
		name: "Checks",
	}));
	await owner.client.project.create({
		id: projectId,
		name: "Checks",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId,
	});
	workspaceSpaceId = (
		(await sql`SELECT spaceId FROM workspace WHERE id = ${workspaceId}`) as {
			spaceId: string;
		}[]
	)[0]?.spaceId as string;
	projectSpaceId = (
		(await sql`SELECT spaceId FROM project WHERE id = ${projectId}`) as {
			spaceId: string;
		}[]
	)[0]?.spaceId as string;
});

const removeFromProject = (userId: string): Statement => [
	"DELETE FROM auth_space_member WHERE spaceId = ? AND userId = ?",
	projectSpaceId,
	userId,
];

const deleteStateMovingTo = (
	stateId: string,
	targetId: string,
): Statement[] => [
	["UPDATE issue SET state = ? WHERE state = ?", targetId, stateId],
	["DELETE FROM state WHERE id = ?", stateId],
];

const createIssue = (fields: Record<string, string>) =>
	owner.client.issue.create({
		title: "checked",
		description: "",
		state: fields.state ?? "",
		workspaceId,
		projectId,
		...fields,
	});

describe("a check before a write still holds when another process changes the data in between", () => {
	test("creating an item in a state another process deletes", async () => {
		const [gone, target] = await Promise.all([
			newState("Create gone"),
			newState("Create target"),
		]);
		const { error } = await whileAnotherProcessWrites(
			deleteStateMovingTo(gone.id, target.id),
			() => createIssue({ state: gone.id }),
		);
		expect(messageOf(error)).toBe("This state doesn't belong to the project");
	});

	test("moving an item to a state another process deletes", async () => {
		const [gone, target] = await Promise.all([
			newState("Update gone"),
			newState("Update target"),
		]);
		const issue = await createIssue({ state: target.id });
		const { error } = await whileAnotherProcessWrites(
			deleteStateMovingTo(gone.id, target.id),
			() => owner.client.issue.update({ id: issue.id, state: gone.id }),
		);
		expect(messageOf(error)).toBe("This state doesn't belong to the project");
	});

	test("creating an item assigned to someone another process removes from the project", async () => {
		const assignee = await createUser("create-assignee");
		await addToWorkspace(assignee, "member");
		await owner.client.projectMembers.add({
			projectId,
			userId: assignee.id,
			role: "member",
		});
		const state = await newState("Assign on create");

		const { error } = await whileAnotherProcessWrites(
			[removeFromProject(assignee.id)],
			() => createIssue({ state: state.id, assignee: assignee.id }),
		);
		expect(messageOf(error)).toBe(
			"Work items can only be assigned to project members",
		);
	});

	test("assigning an item to someone another process removes from the project", async () => {
		const assignee = await createUser("update-assignee");
		await addToWorkspace(assignee, "member");
		await owner.client.projectMembers.add({
			projectId,
			userId: assignee.id,
			role: "member",
		});
		const state = await newState("Assign on update");
		const issue = await createIssue({ state: state.id });

		const { error } = await whileAnotherProcessWrites(
			[removeFromProject(assignee.id)],
			() => owner.client.issue.update({ id: issue.id, assignee: assignee.id }),
		);
		expect(messageOf(error)).toBe(
			"Work items can only be assigned to project members",
		);
	});

	test("creating a sub-item of an item another process deletes", async () => {
		const state = await newState("Parent gone");
		const parent = await createIssue({ state: state.id });
		const { error } = await whileAnotherProcessWrites(
			[["DELETE FROM issue WHERE id = ?", parent.id]],
			() => createIssue({ state: state.id, parentId: parent.id }),
		);
		expect(messageOf(error)).toBe(
			"The parent must be a work item in the same project",
		);
	});

	test("a state added while another process adds one gets its own position", async () => {
		const { next } = (
			(await sql`SELECT MAX(position) + 1 AS next FROM state WHERE projectId = ${projectId}`) as {
				next: number;
			}[]
		)[0] as { next: number };
		const { error } = await whileAnotherProcessWrites(
			[
				[
					`INSERT INTO state (id, value, name, color, "group", projectId, isDefault, position)
					VALUES (?, 'other', 'Other process', '#000000', 'started', ?, 0, ?)`,
					crypto.randomUUID(),
					projectId,
					next,
				],
			],
			() => newState("This process"),
		);
		expect(error).toBeUndefined();
		const positions = (
			(await sql`SELECT position FROM state WHERE projectId = ${projectId}`) as {
				position: number;
			}[]
		).map((row) => row.position);
		expect(new Set(positions).size).toBe(positions.length);
	});

	test("reordering states while another process adds one asks for the full list", async () => {
		const ids = (await owner.client.states.find({ projectId })).map(
			(found) => found.id,
		);
		// After the end, since a state deleted by another test leaves a gap.
		const { next } = (
			(await sql`SELECT MAX(position) + 1 AS next FROM state WHERE projectId = ${projectId}`) as {
				next: number;
			}[]
		)[0] as { next: number };
		const { error } = await whileAnotherProcessWrites(
			[
				[
					`INSERT INTO state (id, value, name, color, "group", projectId, isDefault, position)
					VALUES (?, 'added', 'Added meanwhile', '#000000', 'started', ?, 0, ?)`,
					crypto.randomUUID(),
					projectId,
					next,
				],
			],
			() =>
				owner.client.state.reorder({ projectId, stateIds: ids.toReversed() }),
		);
		expect(messageOf(error)).toBe(
			"The order must list every state in the project once",
		);
	});

	test("an admin stepping down while another process demotes the other admin", async () => {
		const other = await createUser("other-admin");
		await addToWorkspace(other, "admin");
		const ownerMember = (
			await owner.client.workspaceMembers.find({ workspaceId })
		).find((member) => member.userId === owner.id);
		if (!ownerMember) throw new Error("Expected the owner to be a member");

		const { error } = await whileAnotherProcessWrites(
			[
				[
					"UPDATE auth_space_member SET role = 'member' WHERE spaceId = ? AND userId = ?",
					workspaceSpaceId,
					other.id,
				],
			],
			() =>
				owner.client.workspaceMembers.updateRole({
					workspaceId,
					memberId: ownerMember.id,
					role: "member",
				}),
		);
		expect(messageOf(error)).toBe(
			"Make someone else an admin first, or delete the workspace.",
		);
		const admins = await sql`
			SELECT id FROM auth_space_member WHERE spaceId = ${workspaceSpaceId} AND role = 'admin'
		`;
		expect(admins.length).toBe(1);
	});

	test("adding someone to a project while another process removes them from the workspace", async () => {
		const leaving = await createUser("leaving");
		await addToWorkspace(leaving, "member");

		const { error } = await whileAnotherProcessWrites(
			[
				[
					"DELETE FROM auth_space_member WHERE spaceId = ? AND userId = ?",
					workspaceSpaceId,
					leaving.id,
				],
			],
			() =>
				owner.client.projectMembers.add({
					projectId,
					userId: leaving.id,
					role: "member",
				}),
		);
		expect(messageOf(error)).toBe(
			"This user does not have access to the workspace",
		);
	});
});

describe("edits of different fields made at the same moment both stay", () => {
	let stateId: string;
	beforeAll(async () => {
		stateId = (await newState("Concurrent")).id;
	});

	test("changing an item's title while another process changes its priority", async () => {
		const item = await createIssue({ title: "before", state: stateId });

		const { error } = await whileAnotherProcessWrites(
			[["UPDATE issue SET priority = 'high' WHERE id = ?", item.id]],
			() => owner.client.issue.update({ id: item.id, title: "after" }),
		);
		expect(error).toBeUndefined();

		const row = (
			(await sql`SELECT title, priority FROM issue WHERE id = ${item.id}`) as {
				title: string;
				priority: string;
			}[]
		)[0];
		expect(row).toEqual({ title: "after", priority: "high" });
	});

	test("two requests in parallel, one changing the title and one the priority", async () => {
		const item = await createIssue({ title: "start", state: stateId });
		const priorities = ["low", "high"] as const;

		for (let round = 0; round < 30; round++) {
			const title = `round ${round}`;
			const priority = priorities[round % 2] as (typeof priorities)[number];
			await Promise.all([
				owner.client.issue.update({ id: item.id, title }),
				owner.client.issue.update({ id: item.id, priority }),
			]);
			const row = (
				(await sql`SELECT title, priority FROM issue WHERE id = ${item.id}`) as {
					title: string;
					priority: string;
				}[]
			)[0];
			expect(row).toEqual({ title, priority });
		}
	});

	test("the activity log names the value the item really had before the edit", async () => {
		const item = await createIssue({ title: "logged", state: stateId });

		await whileAnotherProcessWrites(
			[["UPDATE issue SET priority = 'high' WHERE id = ?", item.id]],
			() => owner.client.issue.update({ id: item.id, priority: "low" }),
		);

		await eventBus.drain();
		const logged = await sql`
			SELECT oldValue, newValue FROM activity_logs
			WHERE entityId = ${item.id} AND field = 'priority'
		`;
		expect(logged).toEqual([{ oldValue: "high", newValue: "low" }]);
	});

	test("renaming a saved view while another process changes its search", async () => {
		const view = await owner.client.savedViews.create({
			projectId,
			name: "before",
			shared: false,
			search: { q: "old" },
		});

		const { value, error } = await whileAnotherProcessWrites(
			[
				[
					"UPDATE saved_view SET search = ? WHERE id = ?",
					JSON.stringify({ q: "new" }),
					view.id,
				],
			],
			() => owner.client.savedViews.update({ id: view.id, name: "after" }),
		);
		expect(error).toBeUndefined();
		expect(value).toMatchObject({ name: "after", search: { q: "new" } });

		const row = (
			(await sql`SELECT name, search FROM saved_view WHERE id = ${view.id}`) as {
				name: string;
				search: string;
			}[]
		)[0];
		expect(row).toEqual({
			name: "after",
			search: JSON.stringify({ q: "new" }),
		});
	});
});
