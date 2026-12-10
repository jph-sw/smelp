import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { router } = await import("../src/router");
const { mcpResponse } = await import("../src/lib/mcp");

const auth = new Auth();
const WORKSPACE = "required_fields_tests";
const PROJECT = "REQ";
const ENDPOINT = "http://smelp.test/mcp";

const clientFor = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.21" } });

let client: ReturnType<typeof clientFor>;
let userId: string;
let token: string;
let todo: string;
let inProgress: string;
let labelId: string;
let agent: Client;

beforeAll(async () => {
	const { session, user } = await auth.signUp(
		"required-fields@example.test",
		"Required Fields",
		"required",
		"correct-horse-battery",
	);
	userId = user.id;
	client = clientFor(
		new Headers({ cookie: `auth_session=${session.authSessionToken}` }),
	);
	await client.workspace.create({ name: "Required fields tests" });
	await client.project.create({
		id: PROJECT,
		name: "Required",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	const states = await client.states.find({ projectId: PROJECT });
	const started = states.find((state) => state.group === "started");
	const unstarted = states.find((state) => state.group === "unstarted");
	if (!started || !unstarted) throw new Error("Missing default states");
	inProgress = started.id;
	todo = unstarted.id;
	labelId = (
		await client.labels.create({
			projectId: PROJECT,
			name: "Ready",
			color: "#22c55e",
		})
	).id;
	token = (
		await client.apiTokens.create({ name: "Agent", expiresInDays: null })
	).token;
	agent = new Client({ name: "test-agent", version: "1.0.0" });
	await agent.connect(
		new StreamableHTTPClientTransport(new URL(ENDPOINT), {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
			fetch: (url, init) =>
				mcpResponse(new Request(String(url), init), "198.51.100.21"),
		}),
	);
});

afterAll(async () => {
	await agent.close();
});

const require = (requiredFields: ("assignee" | "estimate" | "label")[]) =>
	client.state.setRequiredFields({ id: inProgress, requiredFields });

const create = (fields: Partial<Parameters<typeof client.issue.create>[0]>) =>
	client.issue.create({
		title: "Needs fields",
		description: "",
		state: todo,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
		...fields,
	});

describe("a state's required fields", () => {
	test("are stored in canonical order and listed with the state", async () => {
		const saved = await client.state.setRequiredFields({
			id: inProgress,
			requiredFields: ["estimate", "assignee", "estimate"],
		});
		expect(JSON.parse(saved.requiredFields ?? "")).toEqual([
			"assignee",
			"estimate",
		]);
		const listed = (await client.states.find({ projectId: PROJECT })).find(
			(state) => state.id === inProgress,
		);
		expect(listed?.requiredFields).toBe('["assignee","estimate"]');
	});

	test("refuse a move without them, naming each", async () => {
		await require(["assignee", "estimate"]);
		const item = await create({});
		await expect(
			client.issue.update({ id: item.id, state: inProgress }),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: expect.stringContaining("an assignee and an estimate"),
			data: { requiredFields: ["assignee", "estimate"] },
		});
		expect((await client.issue.find({ issueId: item.id })).state).toBe(todo);
	});

	test("accept a move that sets them in the same update", async () => {
		await require(["assignee", "estimate"]);
		const item = await create({});
		const moved = await client.issue.update({
			id: item.id,
			state: inProgress,
			assignee: userId,
			estimate: 3,
		});
		expect(moved.state).toBe(inProgress);
	});

	test("don't stop edits of an item already in the state", async () => {
		await require([]);
		const item = await create({ state: inProgress });
		await require(["assignee"]);
		const edited = await client.issue.update({ id: item.id, title: "Edited" });
		expect(edited.title).toBe("Edited");
	});

	test("ask for nothing once cleared", async () => {
		await require([]);
		const item = await create({});
		const moved = await client.issue.update({ id: item.id, state: inProgress });
		expect(moved.state).toBe(inProgress);
	});

	test("apply when an item is created in the state", async () => {
		await require(["assignee", "label"]);
		await expect(
			create({ state: inProgress, assignee: null }),
		).rejects.toMatchObject({
			data: { requiredFields: ["assignee", "label"] },
		});
		const created = await create({
			state: inProgress,
			assignee: userId,
			labelIds: [labelId],
		});
		expect(created.state).toBe(inProgress);
		expect((await client.issue.find({ issueId: created.id })).labelIds).toEqual(
			[labelId],
		);
	});

	test("count a label on the item", async () => {
		await require(["label"]);
		const item = await create({});
		await client.issue.setLabels({ id: item.id, labelIds: [labelId] });
		const moved = await client.issue.update({ id: item.id, state: inProgress });
		expect(moved.state).toBe(inProgress);
	});

	test("apply to a bulk move, and to the fields it sets", async () => {
		await require(["assignee"]);
		const ready = await create({ assignee: userId });
		const lacking = await create({ assignee: null });
		await expect(
			client.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [ready.id, lacking.id],
				state: inProgress,
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining("1 of these work items needs"),
		});
		const result = await client.issues.bulkUpdate({
			projectId: PROJECT,
			ids: [ready.id, lacking.id],
			state: inProgress,
			assignee: userId,
		});
		expect(result.updated).toBe(2);
	});

	test("count labels a bulk move adds", async () => {
		await require(["label"]);
		const item = await create({});
		const result = await client.issues.bulkUpdate({
			projectId: PROJECT,
			ids: [item.id],
			state: inProgress,
			addLabelIds: [labelId],
		});
		expect(result.updated).toBe(1);
	});
});

describe("update_work_item", () => {
	const call = async (args: Record<string, unknown>) => {
		const result = (await agent.callTool({
			name: "update_work_item",
			arguments: args,
		})) as { isError?: boolean; content: { text: string }[] };
		return { isError: result.isError ?? false, text: result.content[0]?.text };
	};

	test("refuses a move without the fields and names them", async () => {
		await require(["assignee", "label"]);
		const item = await create({ assignee: null });
		const refused = await call({ key: item.id, state: "In Progress" });
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain("an assignee and a label");
	});

	test("moves when the same call passes them", async () => {
		await require(["assignee", "label"]);
		const item = await create({ assignee: null });
		const moved = await call({
			key: item.id,
			state: "In Progress",
			assignee: "required",
			labels: ["Ready"],
		});
		expect(moved.isError).toBe(false);
		expect(JSON.parse(moved.text ?? "").state).toBe("In Progress");
	});
});
