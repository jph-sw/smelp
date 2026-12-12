import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { projectFullExportResponse } = await import("../src/lib/project-export");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "move_permission_tests";
const PROJECT = "MVP";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`mp-${name}-${userCount}@example.test`,
		name,
		name,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		email: user.email,
		headers,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.10" },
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
let alice: User;
let bob: User;
const state: Record<string, string> = {};

const newIssue = (assignee: string | null = null) =>
	admin.client.issue.create({
		title: "An item",
		description: "",
		state: state.Todo as string,
		assignee,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});

const refused = (call: Promise<unknown>, message: string) =>
	expect(call).rejects.toMatchObject({ code: "FORBIDDEN", message });

beforeAll(async () => {
	admin = await createUser("admin");
	alice = await createUser("Alice");
	bob = await createUser("Bob");
	await admin.client.workspace.create({ name: "Move permission tests" });
	await admin.client.project.create({
		id: PROJECT,
		name: "Moves",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	for (const user of [alice, bob]) {
		await addMember(WORKSPACE, user.id, "member");
		await addMember(PROJECT, user.id, "member");
	}
	for (const s of await admin.client.states.find({ projectId: PROJECT })) {
		state[s.name] = s.id;
	}
});

// Each test starts with every state of the project open to everyone, so none
// depends on what an earlier one restricted.
beforeEach(async () => {
	for (const id of Object.values(state)) {
		await admin.client.state.setMovableBy({ id, movableBy: "everyone" });
	}
});

describe("who can move items into a state", () => {
	test("by default every member who can write may move an item anywhere", async () => {
		const states = await alice.client.states.find({ projectId: PROJECT });
		expect(states.every((s) => s.movableBy === "everyone")).toBe(true);
		const item = await newIssue();
		const moved = await alice.client.issue.update({
			id: item.id,
			state: state.Done,
		});
		expect(moved.state).toBe(state.Done as string);
	});

	test("only project admins may set who can move", async () => {
		await expect(
			alice.client.state.setMovableBy({
				id: state.Done as string,
				movableBy: "admins",
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
	});

	test("admins only: a member is refused, an admin may move", async () => {
		await admin.client.state.setMovableBy({
			id: state.Done as string,
			movableBy: "admins",
		});
		const item = await newIssue();
		await refused(
			alice.client.issue.update({ id: item.id, state: state.Done }),
			"Only project admins can move work items to Done.",
		);
		await refused(
			alice.client.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [item.id],
				state: state.Done,
			}),
			"Only project admins can move work items to Done.",
		);
		// Other edits of the item still go through.
		await alice.client.issue.update({ id: item.id, title: "Renamed" });

		const moved = await admin.client.issue.update({
			id: item.id,
			state: state.Done,
		});
		expect(moved.state).toBe(state.Done as string);
	});

	test("a member can't create an item straight into a restricted state, but always in the default one", async () => {
		const base = {
			title: "New",
			description: "",
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		};
		await admin.client.state.setMovableBy({
			id: state.Done as string,
			movableBy: "admins",
		});
		await refused(
			alice.client.issue.create({ ...base, state: state.Done as string }),
			"Only project admins can move work items to Done.",
		);

		await admin.client.state.setMovableBy({
			id: state.Backlog as string,
			movableBy: "admins",
		});
		const created = await alice.client.issue.create({
			...base,
			state: state.Backlog as string,
		});
		expect(created.state).toBe(state.Backlog as string);
	});

	test("assignee: only the item's assignee may start it", async () => {
		await admin.client.state.setMovableBy({
			id: state["In Progress"] as string,
			movableBy: "assignee",
		});
		const mine = await newIssue(alice.id);
		const theirs = await newIssue(bob.id);

		await alice.client.issue.update({
			id: mine.id,
			state: state["In Progress"],
		});
		await refused(
			alice.client.issue.update({
				id: theirs.id,
				state: state["In Progress"],
			}),
			"Only the item's assignee and project admins can move work items to In Progress.",
		);
		// In a batch, every moved item must be the caller's.
		const another = await newIssue(alice.id);
		await refused(
			alice.client.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [another.id, theirs.id],
				state: state["In Progress"],
			}),
			"Only the item's assignee and project admins can move work items to In Progress.",
		);
	});

	test("named members: only the people named may move items there", async () => {
		const set = await admin.client.state.setMovableBy({
			id: state.Done as string,
			movableBy: "members",
			userIds: [bob.id],
		});
		expect(set.moverIds).toEqual([bob.id]);
		const found = await alice.client.states.find({ projectId: PROJECT });
		expect(found.find((s) => s.id === state.Done)?.moverIds).toEqual([bob.id]);

		const item = await newIssue();
		await refused(
			alice.client.issue.update({ id: item.id, state: state.Done }),
			"Only Bob and project admins can move work items to Done.",
		);
		await bob.client.issue.update({ id: item.id, state: state.Done });
	});

	test("only project members can be named, and other settings clear the names", async () => {
		const outsider = await createUser("outsider");
		await expect(
			admin.client.state.setMovableBy({
				id: state.Done as string,
				movableBy: "members",
				userIds: [outsider.id],
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });

		const set = await admin.client.state.setMovableBy({
			id: state.Done as string,
			movableBy: "admins",
			userIds: [bob.id],
		});
		expect(set.moverIds).toEqual([]);
	});
});

describe("moving an item to another project", () => {
	const TARGET = "MVT";
	const targetState: Record<string, string> = {};

	beforeAll(async () => {
		await admin.client.project.create({
			id: TARGET,
			name: "Move target",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		await addMember(TARGET, alice.id, "member");
		for (const s of await admin.client.states.find({ projectId: TARGET })) {
			targetState[s.name] = s.id;
		}
		await admin.client.state.setMovableBy({
			id: targetState.Done as string,
			movableBy: "admins",
		});
	});

	const doneItem = async () => {
		const item = await newIssue();
		await admin.client.issue.update({ id: item.id, state: state.Done });
		return item;
	};

	test("a member can't land a completed item in the target's admins-only Done", async () => {
		const item = await doneItem();
		await refused(
			alice.client.issue.move({ id: item.id, projectId: TARGET }),
			"Only project admins can move work items to Done.",
		);
		// Nothing moved.
		const [row] = await sql`SELECT projectId FROM issue WHERE id = ${item.id}`;
		expect(row?.projectId).toBe(PROJECT);
	});

	test("an admin's move still lands in Done, and other states move freely", async () => {
		const item = await doneItem();
		const moved = await admin.client.issue.move({
			id: item.id,
			projectId: TARGET,
		});
		expect(moved.state).toBe(targetState.Done as string);

		const open = await newIssue();
		const movedOpen = await alice.client.issue.move({
			id: open.id,
			projectId: TARGET,
		});
		expect(movedOpen.state).toBe(targetState.Todo as string);
	});
});

describe("the full project export", () => {
	const exportedStates = async () => {
		const response = await projectFullExportResponse(
			new Request(`http://localhost/api/projects/${PROJECT}/full-export`, {
				headers: admin.headers,
			}),
			PROJECT,
		);
		const body = (await response.json()) as {
			states: { name: string; movableBy: string; movers: unknown[] }[];
		};
		return Object.fromEntries(body.states.map((s) => [s.name, s]));
	};

	test("says who may move items into each state, naming people by email", async () => {
		await admin.client.state.setMovableBy({
			id: state.Done as string,
			movableBy: "admins",
		});
		await admin.client.state.setMovableBy({
			id: state["In Progress"] as string,
			movableBy: "members",
			userIds: [bob.id, alice.id],
		});
		const states = await exportedStates();
		expect(states.Done).toMatchObject({ movableBy: "admins", movers: [] });
		expect(states.Backlog).toMatchObject({ movableBy: "everyone", movers: [] });
		expect(states["In Progress"]).toMatchObject({
			movableBy: "members",
			movers: [
				{ name: "Alice", email: alice.email },
				{ name: "Bob", email: bob.email },
			],
		});
	});
});
