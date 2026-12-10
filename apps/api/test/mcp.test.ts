import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { mcpResponse } = await import("../src/lib/mcp");

const sql = new DB().sqlite;
const auth = new Auth();

const ENDPOINT = "http://smelp.test/mcp";
const PROJECT = "MCP";
const HIDDEN_PROJECT = "HID";

const clientWith = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.18.5.1" } });

let counter = 0;
async function createUser(displayName: string) {
	counter += 1;
	const { session, user } = await auth.signUp(
		`mcp-${counter}@example.test`,
		`${displayName} Person`,
		displayName,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	const client = clientWith(headers);
	const { token } = await client.apiTokens.create({
		name: "Agent",
		expiresInDays: null,
	});
	return { id: user.id, displayName, headers, client, token };
}
type User = Awaited<ReturnType<typeof createUser>>;

const post = (headers: Record<string, string>) =>
	mcpResponse(
		new Request(ENDPOINT, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...headers,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		}),
		"198.18.5.1",
	);

const clients: Client[] = [];
async function connect(token: string, ip = "198.18.5.1") {
	const client = new Client({ name: "test-agent", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(ENDPOINT), {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
			fetch: (url, init) => mcpResponse(new Request(String(url), init), ip),
		}),
	);
	clients.push(client);
	return client;
}

type ToolResult = { isError?: boolean; content: { text: string }[] };

async function call(client: Client, name: string, args = {}) {
	const result = (await client.callTool({
		name,
		arguments: args,
	})) as ToolResult;
	return { isError: result.isError ?? false, text: result.content[0]?.text };
}

async function value(client: Client, name: string, args = {}) {
	const result = await call(client, name, args);
	if (result.isError) throw new Error(`${name} failed: ${result.text}`);
	return JSON.parse(result.text ?? "");
}

let ada: User;
let grace: User;
let outsider: User;
let workspaceId: string;
let agent: Client;

beforeAll(async () => {
	ada = await createUser("Ada");
	grace = await createUser("Grace");
	outsider = await createUser("Outsider");

	const workspace = await ada.client.workspace.create({ name: "MCP tests" });
	workspaceId = workspace.id;
	await ada.client.project.create({
		id: PROJECT,
		name: "Agents",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId,
	});
	for (const spaceId of [workspaceId, PROJECT]) {
		await sql`INSERT INTO auth_space_member ${sql({
			id: crypto.randomUUID(),
			spaceId,
			userId: grace.id,
			role: "member",
			createdAt: Date.now(),
		})}`;
	}

	const hidden = await outsider.client.workspace.create({
		name: "MCP hidden",
	});
	await outsider.client.project.create({
		id: HIDDEN_PROJECT,
		name: "Hidden",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: hidden.id,
	});

	agent = await connect(ada.token);
});

afterAll(async () => {
	await Promise.all(clients.map((client) => client.close()));
});

describe("signing in", () => {
	test("needs a valid bearer token", async () => {
		const cookie = ada.headers.get("cookie") ?? "";
		for (const headers of <Record<string, string>[]>[
			{},
			{ authorization: "Bearer smelp_not-a-real-token" },
			{ authorization: "Basic YWRhOnB3" },
			{ cookie },
		]) {
			const response = await post(headers);
			expect(response.status).toBe(401);
			expect(response.headers.get("www-authenticate")).toContain(
				'resource_metadata="http://smelp.test/.well-known/oauth-protected-resource/mcp"',
			);
		}

		const response = await post({ authorization: `Bearer ${ada.token}` });
		expect(response.status).toBe(200);
	});

	test("serves only POST, since there are no sessions or streams", async () => {
		for (const method of ["GET", "DELETE"]) {
			const response = await mcpResponse(
				new Request(ENDPOINT, {
					method,
					headers: {
						authorization: `Bearer ${ada.token}`,
						accept: "text/event-stream",
					},
				}),
				"198.18.5.1",
			);
			expect(response.status).toBe(405);
		}
	});

	test("whoami is the token's owner", async () => {
		expect(await value(agent, "whoami")).toEqual({
			name: "Ada",
			fullName: "Ada Person",
			email: expect.stringMatching(/@example\.test$/),
		});
		const other = await connect(grace.token);
		expect((await value(other, "whoami")).name).toBe("Grace");
	});
});

test("finds only workspaces and projects the caller can see", async () => {
	const workspaces = await value(agent, "list_workspaces");
	expect(workspaces).toContainEqual({ id: workspaceId, name: "MCP tests" });
	expect(JSON.stringify(workspaces)).not.toContain("MCP hidden");
	const projects = (await value(agent, "list_projects")).map(
		(project: { key: string }) => project.key,
	);
	expect(projects).toContain(PROJECT);
	expect(projects).not.toContain(HIDDEN_PROJECT);
});

describe("working on an item", () => {
	test("create, read, update and comment by key, in Markdown", async () => {
		const description = "## Steps\n\n- open the board\n- **drag** a card";
		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Wire up the agent",
			description,
			assignee: "grace",
		});
		expect(created.key).toMatch(/^MCP-\d+$/);
		expect(created).toMatchObject({
			title: "Wire up the agent",
			state: "Backlog",
			assignee: "Grace",
			project: PROJECT,
			description,
			comments: [],
		});

		const updated = await value(agent, "update_work_item", {
			key: created.key,
			state: "in progress",
			title: "Wire up the MCP agent",
		});
		expect(updated).toMatchObject({
			key: created.key,
			title: "Wire up the MCP agent",
			state: "In Progress",
			assignee: "Grace",
			description,
		});

		const comment = "Looks good, see `mcp.ts`.";
		const added = await value(agent, "add_comment", {
			key: created.key,
			body: comment,
		});
		const item = await value(agent, "get_work_item", { key: created.key });
		expect(item.state).toBe("In Progress");
		expect(item.comments).toEqual([
			{
				id: added.id,
				replyTo: null,
				author: "Ada",
				createdAt: expect.any(String),
				body: comment,
			},
		]);
	});
});

describe("approvals", () => {
	test("an approver approves or declines, and get_work_item shows the decisions", async () => {
		const review = await ada.client.state.create({
			projectId: PROJECT,
			name: "Review",
			color: "#a855f7",
			group: "started",
		});
		await ada.client.approvals.setRule({
			stateId: review.id,
			required: 1,
			approverIds: [grace.id],
		});
		const plain = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "No sign-off needed",
		});
		expect(plain.approvals).toBeNull();

		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Ship the release notes",
			state: "Review",
		});
		expect(created.approvals).toMatchObject({
			state: "Review",
			required: 1,
			approved: 0,
			declined: 0,
			blockedReason: expect.stringContaining("needs 1 more approval in Review"),
			canDecide: false,
			approvers: [
				{ name: "Grace", decision: null, comment: null, decidedAt: null },
			],
		});

		// Ada isn't an approver for Review.
		const refused = await call(agent, "approve_work_item", {
			key: created.key,
		});
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain("You aren't an approver for this state");

		const approver = await connect(grace.token);
		const missingReason = await call(approver, "decline_work_item", {
			key: created.key,
		});
		expect(missingReason.isError).toBe(true);
		const declined = await value(approver, "decline_work_item", {
			key: created.key,
			comment: "Add the upgrade steps",
		});
		expect(declined).toMatchObject({
			declined: 1,
			canDecide: true,
			blockedReason: expect.stringContaining("was declined in Review"),
			approvers: [
				{
					name: "Grace",
					decision: "declined",
					comment: "Add the upgrade steps",
				},
			],
		});

		const approved = await value(approver, "approve_work_item", {
			key: created.key,
		});
		expect(approved).toMatchObject({
			approved: 1,
			declined: 0,
			blockedReason: null,
		});
		const item = await value(approver, "get_work_item", { key: created.key });
		expect(item.approvals.approvers).toEqual([
			{
				name: "Grace",
				decision: "approved",
				comment: null,
				decidedAt: expect.any(String),
			},
		]);

		const feed = await ada.client.activity.findWorkspace({ workspaceId });
		expect(
			feed.events
				.filter((event) => event.type === "issue.approval_decided")
				.map((event) => [event.actorName, event.issue?.id, event.details]),
		).toEqual([
			["Grace", created.key, { to: "approved", name: "Review" }],
			["Grace", created.key, { to: "declined", name: "Review" }],
		]);
	});
});

describe("errors come back as tool errors", () => {
	test("a project or item the caller can't see", async () => {
		const hidden = await outsider.client.issue.create({
			title: "Secret",
			description: "",
			state: (
				await outsider.client.states.find({ projectId: HIDDEN_PROJECT })
			)[0]?.id as string,
			workspaceId: (
				await outsider.client.project.find({ projectId: HIDDEN_PROJECT })
			).workspaceId,
			projectId: HIDDEN_PROJECT,
		});

		for (const [name, args] of [
			["get_work_item", { key: hidden.id }],
			["add_comment", { key: hidden.id, body: "Let me in" }],
			["create_work_item", { project: HIDDEN_PROJECT, title: "Sneaky" }],
			["list_states", { project: HIDDEN_PROJECT }],
			["get_work_item", { key: "MCP-9999" }],
		] as const) {
			const result = await call(agent, name, args);
			expect(result.isError).toBe(true);
			expect(result.text).toMatch(/Forbidden|Not Found/);
		}
		expect(
			(await outsider.client.comments.find({ issueId: hidden.id })).items,
		).toEqual([]);
	});

	test("input the API refuses says why", async () => {
		const result = await call(agent, "create_work_item", {
			project: PROJECT,
			title: "x".repeat(121),
		});
		expect(result.isError).toBe(true);
		expect(result.text).toContain("Input validation failed");
	});
});
