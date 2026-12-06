import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { router } = await import("../src/router");

const auth = new Auth();

const WORKSPACE = "search_groups";
const PROJECT = "SGA";

async function createUser(name: string) {
	const { session, user } = await auth.signUp(
		`sgroups-${name}@example.test`,
		`sgroups-${name}`,
		`sgroups-${name}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.40" },
		}),
	};
}

let owner: Awaited<ReturnType<typeof createUser>>;
const ids: Record<string, string> = {};

const find = (query: string) =>
	owner.client.issues.search({ workspaceId: WORKSPACE, query });
const expectIds = async (query: string, names: string[]) =>
	expect((await find(query)).map((issue) => issue.id).sort()).toEqual(
		names.map((name) => ids[name] as string).sort(),
	);
const rejects = (query: string, message: string) =>
	expect(find(query)).rejects.toMatchObject({
		code: "BAD_REQUEST",
		message: expect.stringContaining(message),
	});

beforeAll(async () => {
	owner = await createUser("owner");
	await owner.client.workspace.create({ name: "Search groups" });
	await owner.client.project.create({
		id: PROJECT,
		name: "Search groups",
		description: "",
		access: "public",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	const [state] = await owner.client.states.find({ projectId: PROJECT });
	if (!state) throw new Error("Expected a state");
	const label = await owner.client.labels.create({
		projectId: PROJECT,
		name: "ui",
		color: "#3366ff",
	});

	const items: [
		string,
		{
			type?: "bug" | "task";
			priority?: "urgent" | "low";
			mine?: boolean;
			ui?: boolean;
		},
	][] = [
		["urgent bug", { type: "bug", priority: "urgent" }],
		["low bug", { type: "bug", priority: "low" }],
		["urgent task", { type: "task", priority: "urgent" }],
		["my task", { type: "task", mine: true }],
		["my ui bug", { type: "bug", mine: true, ui: true }],
		["ui task", { type: "task", ui: true }],
	];
	for (const [name, changes] of items) {
		const issue = await owner.client.issue.create({
			title: `Grouped ${name}`,
			description: "",
			state: state.id,
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		});
		await owner.client.issue.update({
			id: issue.id,
			type: changes.type,
			priority: changes.priority,
			assignee: changes.mine ? owner.id : undefined,
		});
		if (changes.ui) {
			await owner.client.issue.setLabels({
				id: issue.id,
				labelIds: [label.id],
			});
		}
		ids[name] = issue.id;
	}
});

describe("issues.search with OR and groups", () => {
	test("(type:bug priority:urgent) OR assignee:me finds urgent bugs and my items", async () => {
		await expectIds("(type:bug priority:urgent) OR assignee:me", [
			"urgent bug",
			"my task",
			"my ui bug",
		]);
	});

	test("OR joins different keys, and plain neighbours still all apply", async () => {
		await expectIds("priority:urgent OR label:ui", [
			"urgent bug",
			"urgent task",
			"my ui bug",
			"ui task",
		]);
		await expectIds("type:bug priority:urgent OR label:ui", [
			"urgent bug",
			"my ui bug",
			"ui task",
		]);
	});

	test("groups nest, and text applies to the whole search", async () => {
		await expectIds("type:task (priority:urgent OR (label:ui -assignee:me))", [
			"urgent task",
			"ui task",
		]);
		await expectIds("Grouped bug (priority:urgent OR assignee:me)", [
			"urgent bug",
			"my ui bug",
		]);
	});

	test("a minus before a group leaves out what the group matches", async () => {
		await expectIds("-(type:bug priority:urgent) -label:ui", [
			"low bug",
			"urgent task",
			"my task",
		]);
		await expectIds("-(assignee:me OR priority:urgent) type:bug", ["low bug"]);
	});

	test("the same key in separate groups needs both", async () => {
		await expectIds("(type:bug) type:task", []);
		await expectIds("type:bug type:task priority:urgent", [
			"urgent bug",
			"urgent task",
		]);
	});

	test("reports unbalanced parentheses and a dangling OR", async () => {
		await rejects("(type:bug", "Close every ( with a ), like");
		await rejects("type:bug)", "A ) has no ( before it.");
		await rejects("type:bug OR", "Put OR between two filters or groups");
		await rejects("OR type:bug", "Put OR between two filters or groups");
		await rejects("crash OR type:bug", "Put OR between two filters or groups");
	});

	test("checks names inside groups too", async () => {
		await rejects("type:bug OR -(label:nope)", "No project here has a label");
	});
});
