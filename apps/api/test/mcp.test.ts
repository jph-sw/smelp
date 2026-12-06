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
const { notificationsIdle } = await import("../src/lib/notifications");
const { uploadAttachment } = await import("../src/lib/attachments");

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
// Every call counts against the caller IP's rate limit, so a group of tests
// with its own IP leaves room for the rest of the file.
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

	test("auth.me answers to the token too", async () => {
		const client = clientWith(
			new Headers({ authorization: `Bearer ${ada.token}` }),
		);
		expect((await client.auth.me()).user.id).toBe(ada.id);
	});
});

test("lists the tools an agent works with", async () => {
	const { tools } = await agent.listTools();
	expect(tools.map((tool) => tool.name).sort()).toEqual([
		"add_comment",
		"add_link",
		"add_relation",
		"create_cycle",
		"create_label",
		"create_module",
		"create_project",
		"create_release",
		"create_work_item",
		"create_workspace",
		"get_work_item",
		"list_activity",
		"list_attachments",
		"list_cycle_work_items",
		"list_cycles",
		"list_fields",
		"list_labels",
		"list_links",
		"list_members",
		"list_modules",
		"list_my_work_items",
		"list_notifications",
		"list_projects",
		"list_releases",
		"list_saved_searches",
		"list_states",
		"list_work_items",
		"list_workspaces",
		"mark_notification_read",
		"move_work_item",
		"read_attachment",
		"remove_link",
		"remove_relation",
		"search_work_items",
		"update_cycle",
		"update_module",
		"update_release",
		"update_work_item",
		"whoami",
	]);
	for (const tool of tools) expect(tool.description).toBeTruthy();
});

test("finds workspaces, projects and states", async () => {
	// Other tests here may have made Ada more workspaces, but never the hidden one.
	const workspaces = await value(agent, "list_workspaces");
	expect(workspaces).toContainEqual({ id: workspaceId, name: "MCP tests" });
	expect(JSON.stringify(workspaces)).not.toContain("MCP hidden");
	const projects = (await value(agent, "list_projects")).map(
		(project: { key: string }) => project.key,
	);
	expect(projects).toContain(PROJECT);
	expect(projects).not.toContain(HIDDEN_PROJECT);
	const states = await value(agent, "list_states", { project: PROJECT });
	expect(states.map((state: { name: string }) => state.name)).toEqual([
		"Backlog",
		"Todo",
		"In Progress",
		"Done",
	]);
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
		expect(created.url).toBe(
			`http://smelp.test/${workspaceId}/browse/${created.key}`,
		);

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
		const reply = await value(agent, "add_comment", {
			key: created.key,
			body: "Agreed.",
			replyTo: added.id,
		});
		expect(reply.replyTo).toBe(added.id);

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
			{
				id: reply.id,
				replyTo: added.id,
				author: "Ada",
				createdAt: expect.any(String),
				body: "Agreed.",
			},
		]);

		const stored = await ada.client.issue.find({ issueId: created.key });
		expect(stored.description).toBe(description);
		expect(stored.createdBy).toBe(ada.id);
	});

	test("names the item's labels", async () => {
		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Tagged for the agent",
		});
		expect(created.labels).toEqual([]);
		const labelIds = [];
		for (const name of ["urgent-fix", "Backend"]) {
			const label = await ada.client.labels.create({
				projectId: PROJECT,
				name,
				color: "#336699",
			});
			labelIds.push(label.id);
		}
		await ada.client.issue.setLabels({ id: created.key, labelIds });
		const item = await value(agent, "get_work_item", { key: created.key });
		expect(item.labels).toEqual(["Backend", "urgent-fix"]);
	});

	test("lists the project's labels and sets them by name", async () => {
		for (const name of ["frontend", "docs"]) {
			await ada.client.labels.create({
				projectId: PROJECT,
				name,
				color: "#22aa66",
			});
		}
		const labels = await value(agent, "list_labels", { project: PROJECT });
		expect(labels).toContainEqual({ name: "frontend", color: "#22aa66" });
		expect(labels).toContainEqual({ name: "docs", color: "#22aa66" });

		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Polish the board",
			labels: ["Frontend", " frontend "],
		});
		expect(created.labels).toEqual(["frontend"]);
		expect(
			(await value(agent, "get_work_item", { key: created.key })).labels,
		).toEqual(["frontend"]);

		const added = await value(agent, "update_work_item", {
			key: created.key,
			labels: [...created.labels, "docs"],
		});
		expect(added.labels.sort()).toEqual(["docs", "frontend"]);

		const cleared = await value(agent, "update_work_item", {
			key: created.key,
			labels: [],
		});
		expect(cleared.labels).toEqual([]);
	});

	test("unassigns with null, and shows up for the assignee", async () => {
		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Assigned to Grace",
			assignee: "Grace",
		});
		const forGrace = await connect(grace.token);
		const mine = await value(forGrace, "list_my_work_items");
		expect(mine.map((item: { key: string }) => item.key)).toContain(
			created.key,
		);

		const updated = await value(agent, "update_work_item", {
			key: created.key,
			assignee: null,
		});
		expect(updated.assignee).toBeNull();
	});

	test("sets and changes the type", async () => {
		const task = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Plain work",
		});
		expect(task.type).toBe("task");

		const bug = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "It crashes",
			type: "bug",
		});
		expect(bug.type).toBe("bug");

		const story = await value(agent, "update_work_item", {
			key: bug.key,
			type: "story",
		});
		expect(story.type).toBe("story");
		expect((await ada.client.issue.find({ issueId: bug.key })).type).toBe(
			"story",
		);

		const refused = await call(agent, "update_work_item", {
			key: bug.key,
			type: "incident",
		});
		expect(refused.isError).toBe(true);
	});

	test("sets and changes the priority", async () => {
		const plain = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Whenever",
		});
		expect(plain.priority).toBe("none");

		const high = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Soon please",
			priority: "high",
		});
		expect(high.priority).toBe("high");

		const urgent = await value(agent, "update_work_item", {
			key: high.key,
			priority: "urgent",
		});
		expect(urgent.priority).toBe("urgent");
		expect((await ada.client.issue.find({ issueId: high.key })).priority).toBe(
			"urgent",
		);

		const refused = await call(agent, "update_work_item", {
			key: high.key,
			priority: "p0",
		});
		expect(refused.isError).toBe(true);
	});

	test("starts an item from a template, keeping what the agent passes", async () => {
		const missing = await call(agent, "create_work_item", {
			project: PROJECT,
			title: "No templates yet",
			template: "Bug report",
		});
		expect(missing.isError).toBe(true);
		expect(missing.text).toContain("has no work item templates");

		const label = await ada.client.labels.create({
			projectId: PROJECT,
			name: "from-template",
			color: "#aa3366",
		});
		await ada.client.issueTemplates.create({
			projectId: PROJECT,
			name: "Bug report",
			type: "bug",
			description: "## Steps\n\n## Expected\n\n## Actual",
			priority: "high",
			labelIds: [label.id],
		});

		const filled = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Crash on save",
			template: "bug REPORT",
		});
		expect(filled).toMatchObject({
			type: "bug",
			priority: "high",
			labels: ["from-template"],
		});
		expect(
			(await ada.client.issue.find({ issueId: filled.key })).description,
		).toBe("## Steps\n\n## Expected\n\n## Actual");

		const own = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Crash on load",
			template: "Bug report",
			description: "Already known",
			priority: "low",
			labels: [],
		});
		expect(own).toMatchObject({ type: "bug", priority: "low", labels: [] });
		expect(
			(await ada.client.issue.find({ issueId: own.key })).description,
		).toBe("Already known");

		const unknown = await call(agent, "create_work_item", {
			project: PROJECT,
			title: "Wrong template",
			template: "Feature",
		});
		expect(unknown.isError).toBe(true);
		expect(unknown.text).toContain("Templates: Bug report");
	});

	test("sets, shows and clears the due date", async () => {
		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Ship by Friday",
			dueDate: "2026-11-20",
		});
		expect(created.dueDate).toBe("2026-11-20");
		expect(
			(await value(agent, "get_work_item", { key: created.key })).dueDate,
		).toBe("2026-11-20");

		const cleared = await value(agent, "update_work_item", {
			key: created.key,
			dueDate: null,
		});
		expect(cleared.dueDate).toBeNull();

		const refused = await call(agent, "update_work_item", {
			key: created.key,
			dueDate: "2026-02-30",
		});
		expect(refused.isError).toBe(true);
	});

	test("sets, changes and clears the estimate", async () => {
		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Estimate me",
			estimate: 0.5,
		});
		expect(created.estimate).toBe(0.5);

		const changed = await value(agent, "update_work_item", {
			key: created.key,
			estimate: 13,
		});
		expect(changed.estimate).toBe(13);
		expect(
			(await value(agent, "get_work_item", { key: created.key })).estimate,
		).toBe(13);

		const cleared = await value(agent, "update_work_item", {
			key: created.key,
			estimate: null,
		});
		expect(cleared.estimate).toBeNull();

		const refused = await call(agent, "update_work_item", {
			key: created.key,
			estimate: -2,
		});
		expect(refused.isError).toBe(true);
	});

	test("puts an item under a parent, moves it, and null clears it", async () => {
		const epic = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Agent epic",
			type: "epic",
		});
		const other = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Other epic",
			type: "epic",
		});
		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Under the epic",
			parent: epic.key,
		});
		expect(created.parent).toBe(epic.key);
		expect(
			(await value(agent, "get_work_item", { key: created.key })).parent,
		).toBe(epic.key);

		const moved = await value(agent, "update_work_item", {
			key: created.key,
			parent: other.key,
		});
		expect(moved.parent).toBe(other.key);

		const cleared = await value(agent, "update_work_item", {
			key: created.key,
			parent: null,
		});
		expect(cleared.parent).toBeNull();
	});

	test("lists a work item's sub-items in backlog order", async () => {
		const epic = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Epic with children",
			type: "epic",
		});
		const first = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "First child",
			parent: epic.key,
		});
		const second = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Second child",
			type: "bug",
			parent: epic.key,
		});
		await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Not a child",
		});
		await value(agent, "update_work_item", {
			key: second.key,
			before: first.key,
		});

		const fetched = await value(agent, "get_work_item", { key: epic.key });
		expect(fetched.subItems).toEqual([
			{
				key: second.key,
				title: "Second child",
				type: "bug",
				state: second.state,
			},
			{
				key: first.key,
				title: "First child",
				type: first.type,
				state: first.state,
			},
		]);
		expect(fetched.subItems[0].state).toEqual(expect.any(String));
		expect(first.subItems).toEqual([]);

		await value(agent, "update_work_item", { key: second.key, parent: null });
		expect(
			(await value(agent, "get_work_item", { key: epic.key })).subItems,
		).toEqual([
			{
				key: first.key,
				title: "First child",
				type: first.type,
				state: first.state,
			},
		]);
	});

	test("a parent in another project is refused and changes nothing", async () => {
		await ada.client.project.create({
			id: "MPO",
			name: "Elsewhere",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId,
		});
		const elsewhere = await value(agent, "create_work_item", {
			project: "MPO",
			title: "Foreign epic",
		});

		const refusedCreate = await call(agent, "create_work_item", {
			project: PROJECT,
			title: "Wrong parent",
			parent: elsewhere.key,
		});
		expect(refusedCreate.isError).toBe(true);
		expect(refusedCreate.text).toContain(
			"The parent must be a work item in the same project",
		);
		expect(
			await value(agent, "search_work_items", { query: "Wrong parent" }),
		).toEqual([]);

		const item = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Stays put",
		});
		const refusedUpdate = await call(agent, "update_work_item", {
			key: item.key,
			title: "Moved away",
			parent: elsewhere.key,
		});
		expect(refusedUpdate.isError).toBe(true);
		expect(refusedUpdate.text).toContain(
			"The parent must be a work item in the same project",
		);
		const after = await value(agent, "get_work_item", { key: item.key });
		expect([after.title, after.parent]).toEqual(["Stays put", null]);
	});

	test("search finds items by title or key", async () => {
		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Searchable needle",
		});
		const byTitle = await value(agent, "search_work_items", {
			query: "needle",
		});
		expect(byTitle.map((item: { key: string }) => item.key)).toEqual([
			created.key,
		]);
		const byKey = await value(agent, "search_work_items", {
			query: created.key,
			project: PROJECT,
		});
		expect(byKey[0].title).toBe("Searchable needle");
	});

	test("search takes filters, and skips a workspace that doesn't know a name", async () => {
		const searcher = await createUser("FilterSearch");
		// Its own address, so these calls stay out of the shared rate limit.
		const searchAgent = await connect(searcher.token, "198.18.5.6");
		for (const [name, key] of [
			["Filter one", "FLTA"],
			["Filter two", "FLTB"],
		] as const) {
			const workspace = await value(searchAgent, "create_workspace", { name });
			await value(searchAgent, "create_project", {
				workspace: workspace.id,
				key,
				name,
			});
		}
		const bug = await value(searchAgent, "create_work_item", {
			project: "FLTA",
			title: "Filtered crash",
			type: "bug",
		});
		const chore = await value(searchAgent, "create_work_item", {
			project: "FLTB",
			title: "Filtered chore",
		});
		const label = await searcher.client.labels.create({
			projectId: "FLTA",
			name: "Crashy",
			color: "#3366ff",
		});
		await searcher.client.issue.setLabels({
			id: bug.key,
			labelIds: [label.id],
		});

		for (const query of ["Filtered type:bug", "label:crashy"]) {
			const found = await value(searchAgent, "search_work_items", { query });
			expect(found.map((item: { key: string }) => item.key)).toEqual([bug.key]);
		}
		await searcher.client.cycles.create({
			projectId: "FLTA",
			name: "Filter sprint",
			startDate: "2026-11-01",
			endDate: "2026-11-14",
		});
		await searcher.client.modules.create({
			projectId: "FLTA",
			name: "Filter module",
		});
		await value(searchAgent, "update_work_item", {
			key: bug.key,
			cycle: "Filter sprint",
			module: "Filter module",
		});
		const today = new Date().toISOString().slice(0, 10);
		for (const [query, keys] of [
			['cycle:"filter sprint"', [bug.key]],
			['module:"Filter module"', [bug.key]],
			[`Filtered -type:bug created:>=${today}`, [chore.key]],
			["Filtered -cycle:none", [bug.key]],
		] as const) {
			const found = await value(searchAgent, "search_work_items", { query });
			expect(found.map((item: { key: string }) => item.key).sort()).toEqual([
				...keys,
			]);
		}
		const unknown = await call(searchAgent, "search_work_items", {
			query: "label:nope",
		});
		expect(unknown.isError).toBe(true);
		expect(unknown.text).toContain("No project here has a label named");
	});

	test("lists saved searches and runs one by name", async () => {
		const saver = await createUser("SavedSearcher");
		const saverAgent = await connect(saver.token, "198.18.5.7");
		const ids: string[] = [];
		for (const [name, key] of [
			["Saved one", "SAVA"],
			["Saved two", "SAVB"],
		] as const) {
			const workspace = await value(saverAgent, "create_workspace", { name });
			ids.push(workspace.id);
			await value(saverAgent, "create_project", {
				workspace: workspace.id,
				key,
				name,
			});
		}
		const [first, second] = ids as [string, string];
		const bug = await value(saverAgent, "create_work_item", {
			project: "SAVA",
			title: "Saved crash",
			type: "bug",
		});
		await value(saverAgent, "create_work_item", {
			project: "SAVB",
			title: "Saved crash elsewhere",
			type: "bug",
		});
		await saver.client.savedSearches.create({
			workspaceId: first,
			name: "Crashes",
			query: "crash type:bug",
			shared: true,
		});
		await saver.client.savedSearches.create({
			workspaceId: second,
			name: "Twice",
			query: "crash",
			shared: false,
		});
		await saver.client.savedSearches.create({
			workspaceId: first,
			name: "twice",
			query: "crash",
			shared: false,
		});

		const listed = await value(saverAgent, "list_saved_searches", {
			workspace: first,
		});
		expect(listed).toEqual([
			{
				name: "Crashes",
				query: "crash type:bug",
				workspace: first,
				shared: true,
				mine: true,
			},
			{
				name: "twice",
				query: "crash",
				workspace: first,
				shared: false,
				mine: true,
			},
		]);

		// Only the saved search's own workspace is searched.
		const found = await value(saverAgent, "search_work_items", {
			savedSearch: "crashes",
		});
		expect(found.map((item: { key: string }) => item.key)).toEqual([bug.key]);

		const ambiguous = await call(saverAgent, "search_work_items", {
			savedSearch: "Twice",
		});
		expect(ambiguous.isError).toBe(true);
		expect(ambiguous.text).toContain('2 saved searches are named "Twice"');
		const missing = await call(saverAgent, "search_work_items", {
			savedSearch: "Nope",
		});
		expect(missing.isError).toBe(true);
		expect(missing.text).toContain('No saved search is named "Nope"');
		const both = await call(saverAgent, "search_work_items", {
			query: "crash",
			savedSearch: "Crashes",
		});
		expect(both.isError).toBe(true);
		expect(both.text).toContain("Pass either query or savedSearch.");
	});

	test("reorders the backlog, and a project's search follows that order", async () => {
		const keys: string[] = [];
		for (const title of ["Ordered one", "Ordered two", "Ordered three"]) {
			keys.push(
				(await value(agent, "create_work_item", { project: PROJECT, title }))
					.key,
			);
		}
		const [one, , three] = keys;
		const moved = await value(agent, "update_work_item", {
			key: three,
			after: one,
		});
		expect(moved.title).toBe("Ordered three");

		const found = await value(agent, "search_work_items", {
			query: "Ordered",
			project: PROJECT,
		});
		expect(found.map((item: { title: string }) => item.title)).toEqual([
			"Ordered one",
			"Ordered three",
			"Ordered two",
		]);

		const refused = await call(agent, "update_work_item", {
			key: three,
			before: one,
			after: one,
		});
		expect(refused.isError).toBe(true);
	});

	test("moves an item to another project and still finds it by its old key", async () => {
		const mover = await createUser("Mover");
		const moverAgent = await connect(mover.token);
		const workspace = await value(moverAgent, "create_workspace", {
			name: "Moving workspace",
		});
		for (const key of ["MOVA", "MOVB"]) {
			await value(moverAgent, "create_project", {
				workspace: workspace.id,
				key,
				name: `Project ${key}`,
			});
		}
		const created = await value(moverAgent, "create_work_item", {
			project: "MOVA",
			title: "Filed in the wrong place",
		});
		await value(moverAgent, "add_comment", {
			key: created.key,
			body: "Before the move",
		});

		const moved = await value(moverAgent, "move_work_item", {
			key: created.key,
			project: "MOVB",
		});
		expect(moved).toMatchObject({
			key: "MOVB-1",
			project: "MOVB",
			title: "Filed in the wrong place",
		});

		const comment = await value(moverAgent, "add_comment", {
			key: created.key,
			body: "After the move",
		});
		expect(comment.key).toBe("MOVB-1");
		const item = await value(moverAgent, "get_work_item", {
			key: created.key,
		});
		expect(item.key).toBe("MOVB-1");
		expect(item.comments.map((c: { body: string }) => c.body)).toEqual([
			"Before the move",
			"After the move",
		]);
	});

	test("project search finds all matches even when another project has 60 newer ones", async () => {
		const searcher = await createUser("BusySearch");
		const searchAgent = await connect(searcher.token);
		const workspace = await value(searchAgent, "create_workspace", {
			name: "Busy workspace",
		});
		await value(searchAgent, "create_project", {
			workspace: workspace.id,
			key: "PRJA",
			name: "Project A",
		});
		await value(searchAgent, "create_project", {
			workspace: workspace.id,
			key: "PRJB",
			name: "Project B",
		});

		const bKeys: string[] = [];
		for (let i = 0; i < 5; i++) {
			const created = await value(searchAgent, "create_work_item", {
				project: "PRJB",
				title: `Busy needle B-${i}`,
			});
			bKeys.push(created.key);
		}
		for (let i = 0; i < 60; i++) {
			await value(searchAgent, "create_work_item", {
				project: "PRJA",
				title: `Busy needle A-${i}`,
			});
		}
		// Ensure every project A item sorts ahead of project B on workspace updatedAt.
		await sql`UPDATE issue SET updatedAt = updatedAt + 60000 WHERE projectId = 'PRJA'`;

		const results = await value(searchAgent, "search_work_items", {
			query: "Busy needle",
			project: "PRJB",
		});
		expect(results.map((item: { key: string }) => item.key)).toEqual(bKeys);
	});
});

describe("relating and linking items", () => {
	const newItem = async (title: string) =>
		(await value(agent, "create_work_item", { project: PROJECT, title }))
			.key as string;

	test("adds a blocks relation and a link, and get_work_item shows both", async () => {
		const blocker = await newItem("Ship the schema");
		const blocked = await newItem("Ship the screen");

		const relations = await value(agent, "add_relation", {
			key: blocker,
			kind: "blocks",
			other: blocked,
		});
		expect(relations).toEqual([
			{
				kind: "blocks",
				key: blocked,
				title: "Ship the screen",
				state: "Backlog",
			},
		]);

		const links = await value(agent, "add_link", {
			key: blocker,
			url: "https://example.test/spec",
			title: "Spec",
		});
		expect(links).toEqual([
			{ url: "https://example.test/spec", title: "Spec" },
		]);
		await value(agent, "add_link", {
			key: blocker,
			url: "https://example.test/design",
		});

		const item = await value(agent, "get_work_item", { key: blocker });
		expect(item.relations).toEqual(relations);
		expect(item.links).toEqual([
			{ url: "https://example.test/spec", title: "Spec" },
			{ url: "https://example.test/design", title: null },
		]);
		expect(await value(agent, "list_links", { key: blocker })).toEqual(
			item.links,
		);

		const other = await value(agent, "get_work_item", { key: blocked });
		expect(other.relations).toEqual([
			{
				kind: "blocked_by",
				key: blocker,
				title: "Ship the schema",
				state: "Backlog",
			},
		]);
		expect(other.links).toEqual([]);
	});

	test("removes a relation from either side and a link by its URL", async () => {
		const original = await newItem("Original report");
		const copy = await newItem("Same report again");
		await value(agent, "add_relation", {
			key: copy,
			kind: "duplicates",
			other: original,
		});

		const refused = await call(agent, "add_relation", {
			key: original,
			kind: "relates",
			other: copy,
		});
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain("already related");

		expect(
			await value(agent, "remove_relation", { key: original, other: copy }),
		).toEqual([]);
		expect(
			(await value(agent, "get_work_item", { key: copy })).relations,
		).toEqual([]);
		const missing = await call(agent, "remove_relation", {
			key: original,
			other: copy,
		});
		expect(missing.isError).toBe(true);
		expect(missing.text).toContain(`${original} isn't related to ${copy}`);

		await value(agent, "add_link", {
			key: original,
			url: "https://Example.test",
		});
		await value(agent, "add_link", {
			key: original,
			url: "https://other.test/",
		});
		expect(
			await value(agent, "remove_link", {
				key: original,
				url: "https://example.test",
			}),
		).toEqual([{ url: "https://other.test/", title: null }]);
		const gone = await call(agent, "remove_link", {
			key: original,
			url: "https://example.test",
		});
		expect(gone.isError).toBe(true);
		expect(gone.text).toContain("has no link to");
	});

	test("refuses a URL that isn't http or https, and a self relation", async () => {
		const item = await newItem("Careful links");
		const link = await call(agent, "add_link", {
			key: item,
			url: "javascript:alert(1)",
		});
		expect(link.isError).toBe(true);
		expect(link.text).toContain("Enter a valid http or https link");
		const self = await call(agent, "add_relation", {
			key: item,
			kind: "relates",
			other: item,
		});
		expect(self.isError).toBe(true);
		expect(self.text).toContain("can't be related to itself");
	});

	test("an item the caller can't see can't be related", async () => {
		const item = await newItem("Wants a secret");
		const hidden = await outsider.client.issue.create({
			title: "Secret neighbour",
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
			["add_relation", { key: item, kind: "blocks", other: hidden.id }],
			["add_link", { key: hidden.id, url: "https://example.test" }],
			["list_links", { key: hidden.id }],
		] as const) {
			const result = await call(agent, name, args);
			expect(result.isError).toBe(true);
			expect(result.text).toMatch(/Forbidden|Not Found/);
		}
	});
});

describe("seeing an item's development", () => {
	let devAgent: Client;
	beforeAll(async () => {
		devAgent = await connect(ada.token, "198.18.5.2");
	});

	const addRef = (
		issueId: string,
		ref: { kind: string; ref: string; state?: string; updatedAt: number },
	) =>
		sql`INSERT INTO issue_github_ref ${sql({
			id: crypto.randomUUID(),
			issueId,
			repo: "acme/app",
			kind: ref.kind,
			ref: ref.ref,
			title: `${ref.kind} ${ref.ref}`,
			url: `https://github.com/acme/app/${ref.kind}/${ref.ref}`,
			state: ref.state ?? null,
			author: "ada",
			createdAt: ref.updatedAt,
			updatedAt: ref.updatedAt,
		})}`;

	test("get_work_item lists a merged pull request, branches and the latest commits", async () => {
		const { key } = await value(devAgent, "create_work_item", {
			project: PROJECT,
			title: "Shipped through a PR",
		});
		expect(
			(await value(devAgent, "get_work_item", { key })).development,
		).toEqual({ pullRequests: [], branches: [], commits: [], moreCommits: 0 });

		await addRef(key, {
			kind: "pull_request",
			ref: "42",
			state: "merged",
			updatedAt: 1000,
		});
		await addRef(key, { kind: "branch", ref: "feat/ship", updatedAt: 1000 });
		for (let index = 1; index <= 12; index += 1) {
			await addRef(key, {
				kind: "commit",
				ref: `sha${index}`,
				updatedAt: index,
			});
		}

		const { development } = await value(devAgent, "get_work_item", { key });
		expect(development.pullRequests).toEqual([
			{
				number: 42,
				title: "pull_request 42",
				url: "https://github.com/acme/app/pull_request/42",
				state: "merged",
				repo: "acme/app",
			},
		]);
		expect(development.branches).toEqual([
			{
				name: "feat/ship",
				url: "https://github.com/acme/app/branch/feat/ship",
				repo: "acme/app",
			},
		]);
		expect(development.commits).toHaveLength(10);
		expect(development.commits[0]).toEqual({
			sha: "sha12",
			title: "commit sha12",
			author: "ada",
			url: "https://github.com/acme/app/commit/sha12",
			repo: "acme/app",
		});
		expect(development.commits.at(-1).sha).toBe("sha3");
		expect(development.moreCommits).toBe(2);
	});
});

describe("reading a project's backlog and members", () => {
	const BACKLOG = "MLW";
	let lead: User;
	let leadAgent: Client;
	let keys: [string, string, string];

	type Listing = {
		total: number;
		nextOffset: number | null;
		items: { key: string; [field: string]: unknown }[];
	};
	const list = (args: Record<string, unknown> = {}) =>
		value(leadAgent, "list_work_items", {
			project: BACKLOG,
			...args,
		}) as Promise<Listing>;
	const listedKeys = async (args: Record<string, unknown> = {}) =>
		(await list(args)).items.map((item) => item.key);

	beforeAll(async () => {
		lead = await createUser("Lead");
		leadAgent = await connect(lead.token);
		const workspace = await value(leadAgent, "create_workspace", {
			name: "Backlog",
		});
		await value(leadAgent, "create_project", {
			workspace: workspace.id,
			key: BACKLOG,
			name: "Backlog",
		});
		for (const spaceId of [workspace.id, BACKLOG]) {
			await sql`INSERT INTO auth_space_member ${sql({
				id: crypto.randomUUID(),
				spaceId,
				userId: grace.id,
				role: "member",
				createdAt: Date.now(),
			})}`;
		}
		const create = async (title: string): Promise<string> =>
			(await value(leadAgent, "create_work_item", { project: BACKLOG, title }))
				.key;
		keys = [
			await create("First"),
			await create("Second"),
			await create("Third"),
		];
		await value(leadAgent, "update_work_item", {
			key: keys[2],
			before: keys[0],
		});
		await value(leadAgent, "update_work_item", {
			key: keys[1],
			assignee: "Grace",
			state: "Todo",
		});
	});

	test("lists members with the names assignee takes", async () => {
		const members = await value(leadAgent, "list_members", {
			project: BACKLOG,
		});
		expect(members).toEqual([
			{
				name: "Grace",
				fullName: "Grace Person",
				email: expect.stringContaining("@example.test"),
				role: "member",
			},
			{
				name: "Lead",
				fullName: "Lead Person",
				email: expect.stringContaining("@example.test"),
				role: "admin",
			},
		]);

		const assigned = await value(leadAgent, "update_work_item", {
			key: keys[1],
			assignee: members[0].name,
			state: "Todo",
		});
		expect(assigned.assignee).toBe("Grace");
	});

	test("lists every item in backlog order, and filters by state and assignee", async () => {
		const all = await list();
		expect(all.total).toBe(3);
		expect(all.nextOffset).toBeNull();
		expect(all.items.map((item) => item.key)).toEqual([
			keys[2],
			keys[0],
			keys[1],
		]);
		expect(all.items[2]).toEqual({
			key: keys[1],
			title: "Second",
			type: "task",
			priority: "none",
			state: "Todo",
			assignee: "Grace",
			estimate: null,
			dueDate: null,
			parent: null,
		});

		expect(await listedKeys({ assignee: "grace" })).toEqual([keys[1]]);
		expect(await listedKeys({ assignee: null })).toEqual([keys[2], keys[0]]);
		expect(await listedKeys({ state: "todo" })).toEqual([keys[1]]);
		expect(await listedKeys({ state: "Backlog", assignee: "Grace" })).toEqual(
			[],
		);
	});

	test("pages through the matches", async () => {
		const first = await list({ limit: 2 });
		expect(first.total).toBe(3);
		expect(first.nextOffset).toBe(2);
		expect(first.items.map((item) => item.key)).toEqual([keys[2], keys[0]]);
		const last = await list({ limit: 2, offset: first.nextOffset });
		expect(last.nextOffset).toBeNull();
		expect(last.items.map((item) => item.key)).toEqual([keys[1]]);
	});

	test("filters by cycle and module by name", async () => {
		await lead.client.cycles.create({
			projectId: BACKLOG,
			name: "Sprint A",
			startDate: new Date().toISOString().slice(0, 10),
			endDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
				.toISOString()
				.slice(0, 10),
		});
		await lead.client.modules.create({ projectId: BACKLOG, name: "Search" });
		await value(leadAgent, "update_work_item", {
			key: keys[0],
			cycle: "Sprint A",
		});
		await value(leadAgent, "update_work_item", {
			key: keys[1],
			module: "Search",
		});

		expect(await listedKeys({ cycle: "current" })).toEqual([keys[0]]);
		expect(await listedKeys({ module: "search" })).toEqual([keys[1]]);
		expect(await listedKeys({ cycle: "Sprint A", module: "Search" })).toEqual(
			[],
		);
	});

	test("an unknown filter value names the valid ones", async () => {
		const state = await call(leadAgent, "list_work_items", {
			project: BACKLOG,
			state: "Doing",
		});
		expect(state.isError).toBe(true);
		expect(state.text).toContain(
			"Valid states: Backlog, Todo, In Progress, Done",
		);

		const assignee = await call(leadAgent, "list_work_items", {
			project: BACKLOG,
			assignee: "Nobody",
		});
		expect(assignee.isError).toBe(true);
		expect(assignee.text).toContain("Members: Grace, Lead");
	});

	test("a project the caller can't see is refused", async () => {
		for (const tool of ["list_work_items", "list_members"]) {
			const result = await call(leadAgent, tool, { project: HIDDEN_PROJECT });
			expect(result.isError).toBe(true);
		}
	});
});

describe("planning cycles and modules", () => {
	const CYCLES = "MCC";
	const day = (offset: number) =>
		new Date(Date.now() + offset * 24 * 60 * 60 * 1000)
			.toISOString()
			.slice(0, 10);
	let planner: User;
	let plannerAgent: Client;
	let planningWorkspace: string;

	type CycleListing = {
		name: string;
		status: string;
		progress: { total: number; points: { total: number } };
	};
	const currentCycle = async (project: string) =>
		(
			(await value(plannerAgent, "list_cycles", {
				project,
			})) as CycleListing[]
		).find((cycle) => cycle.status === "current");

	beforeAll(async () => {
		planner = await createUser("Planner");
		plannerAgent = await connect(planner.token);
		const workspace = await value(plannerAgent, "create_workspace", {
			name: "Planning",
		});
		planningWorkspace = workspace.id;
		for (const key of [CYCLES, "MNC"]) {
			await value(plannerAgent, "create_project", {
				workspace: workspace.id,
				key,
				name: `Planning ${key}`,
			});
		}
		const cycles = [
			{ name: "Sprint 1", startDate: day(-20), endDate: day(-8) },
			{ name: "Sprint 2", startDate: day(-7), endDate: day(6), goal: "Ship" },
			{ name: "Sprint 3", startDate: day(7), endDate: day(20) },
			{ name: "Hardening", startDate: day(21), endDate: day(27) },
			{ name: "Hardening", startDate: day(28), endDate: day(34) },
		];
		for (const cycle of cycles) {
			await planner.client.cycles.create({ projectId: CYCLES, ...cycle });
		}
		await planner.client.modules.create({
			projectId: CYCLES,
			name: "Onboarding",
		});
	});

	test("lists past, current and upcoming cycles", async () => {
		const cycles = await value(plannerAgent, "list_cycles", {
			project: CYCLES,
		});
		expect(
			cycles.map((cycle: CycleListing) => [cycle.name, cycle.status]),
		).toEqual([
			["Sprint 1", "completed"],
			["Sprint 2", "current"],
			["Sprint 3", "upcoming"],
			["Hardening", "upcoming"],
			["Hardening", "upcoming"],
		]);
		expect(cycles[1]).toEqual({
			name: "Sprint 2",
			status: "current",
			startDate: day(-7),
			endDate: day(6),
			goal: "Ship",
			progress: {
				total: 0,
				backlog: 0,
				unstarted: 0,
				started: 0,
				completed: 0,
				cancelled: 0,
				points: { total: 0, completed: 0 },
			},
			velocity: null,
		});
	});

	test("files an item into the current cycle and counts it there", async () => {
		// A project of its own, so the other tests' items don't count here.
		const project = "MCF";
		await value(plannerAgent, "create_project", {
			workspace: planningWorkspace,
			key: project,
			name: "Planning MCF",
		});
		for (const cycle of [
			{ name: "Sprint 2", startDate: day(-7), endDate: day(6) },
			{ name: "Sprint 3", startDate: day(7), endDate: day(20) },
		]) {
			await planner.client.cycles.create({ projectId: project, ...cycle });
		}
		const before = await currentCycle(project);
		const created = await value(plannerAgent, "create_work_item", {
			project,
			title: "Sprint work",
			cycle: " Current ",
			estimate: 3,
		});
		expect(created.cycle).toBe("Sprint 2");
		expect(
			(await value(plannerAgent, "get_work_item", { key: created.key })).cycle,
		).toBe("Sprint 2");

		const after = await currentCycle(project);
		expect(after?.progress.total).toBe((before?.progress.total ?? 0) + 1);
		expect(after?.progress.points.total).toBe(
			(before?.progress.points.total ?? 0) + 3,
		);
		expect(
			await value(plannerAgent, "list_cycle_work_items", {
				project,
				cycle: "current",
			}),
		).toEqual([
			{
				key: created.key,
				title: "Sprint work",
				state: created.state,
				assignee: null,
				estimate: 3,
			},
		]);
		expect(
			await value(plannerAgent, "list_cycle_work_items", {
				project,
				cycle: "Sprint 3",
			}),
		).toEqual([]);
	});

	test("moves an item between cycles and modules by name, and null clears them", async () => {
		const created = await value(plannerAgent, "create_work_item", {
			project: CYCLES,
			title: "Planned later",
		});
		expect(created.cycle).toBeNull();
		expect(created.module).toBeNull();

		const moved = await value(plannerAgent, "update_work_item", {
			key: created.key,
			cycle: "sprint 3",
			module: "onboarding",
		});
		expect(moved.cycle).toBe("Sprint 3");
		expect(moved.module).toBe("Onboarding");
		const [onboarding] = await value(plannerAgent, "list_modules", {
			project: CYCLES,
		});
		expect(onboarding).toMatchObject({
			name: "Onboarding",
			lead: null,
			progress: { total: 1, notStarted: 1 },
		});

		const cleared = await value(plannerAgent, "update_work_item", {
			key: created.key,
			cycle: null,
			module: null,
		});
		expect(cleared.cycle).toBeNull();
		expect(cleared.module).toBeNull();
		expect(
			(await value(plannerAgent, "list_modules", { project: CYCLES }))[0]
				.progress.total,
		).toBe(0);
	});

	test("an unknown cycle names the project's cycles and creates nothing", async () => {
		const refused = await call(plannerAgent, "create_work_item", {
			project: CYCLES,
			title: "Lost in time",
			cycle: "Sprint 9",
		});
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain('No cycle "Sprint 9"');
		expect(refused.text).toContain("Sprint 1");
		expect(
			await value(plannerAgent, "search_work_items", { query: "Lost in time" }),
		).toEqual([]);
	});

	test("a cycle name two cycles share is refused as ambiguous", async () => {
		const refused = await call(plannerAgent, "create_work_item", {
			project: CYCLES,
			title: "Which one",
			cycle: "Hardening",
		});
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain(
			'More than one cycle in MCC is named "Hardening"',
		);
	});

	test("asking for the current cycle when none runs today says so", async () => {
		const empty = await call(plannerAgent, "list_cycle_work_items", {
			project: "MNC",
			cycle: "current",
		});
		expect(empty.isError).toBe(true);
		expect(empty.text).toContain("MNC has no cycles");

		await planner.client.cycles.create({
			projectId: "MNC",
			name: "Later",
			startDate: day(3),
			endDate: day(10),
		});
		const refused = await call(plannerAgent, "create_work_item", {
			project: "MNC",
			title: "Right now",
			cycle: "current",
		});
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain("MNC has no current cycle. Cycles: Later");
	});

	test("an unknown module names the project's modules and creates nothing", async () => {
		const refused = await call(plannerAgent, "create_work_item", {
			project: CYCLES,
			title: "Modulo nothing",
			module: "Billing",
		});
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain(
			'No module "Billing" in MCC. Modules: Onboarding',
		);
		expect(
			await value(plannerAgent, "search_work_items", {
				query: "Modulo nothing",
			}),
		).toEqual([]);
	});

	test("an update with a bad cycle leaves the item unchanged", async () => {
		const item = await value(plannerAgent, "create_work_item", {
			project: CYCLES,
			title: "Steady",
			cycle: "Sprint 3",
		});
		const refused = await call(plannerAgent, "update_work_item", {
			key: item.key,
			title: "Moved",
			module: "Onboarding",
			cycle: "Sprint 9",
		});
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain('No cycle "Sprint 9"');
		const after = await value(plannerAgent, "get_work_item", { key: item.key });
		expect([after.title, after.cycle, after.module]).toEqual([
			"Steady",
			"Sprint 3",
			null,
		]);
	});
});

describe("creating cycles, modules and labels", () => {
	const PLAN = "MCP2";
	const day = (offset: number) =>
		new Date(Date.now() + offset * 24 * 60 * 60 * 1000)
			.toISOString()
			.slice(0, 10);
	let lead: User;
	let leadAgent: Client;
	let member: User;
	let memberAgent: Client;

	beforeAll(async () => {
		lead = await createUser("Steward");
		member = await createUser("Helper");
		leadAgent = await connect(lead.token, "198.18.5.3");
		memberAgent = await connect(member.token, "198.18.5.3");
		const workspace = await value(leadAgent, "create_workspace", {
			name: "Plans",
		});
		await value(leadAgent, "create_project", {
			workspace: workspace.id,
			key: PLAN,
			name: "Plans",
		});
		for (const spaceId of [workspace.id, PLAN]) {
			await sql`INSERT INTO auth_space_member ${sql({
				id: crypto.randomUUID(),
				spaceId,
				userId: member.id,
				role: "member",
				createdAt: Date.now(),
			})}`;
		}
	});

	test("creates a cycle and a module, and an item goes in each", async () => {
		const cycle = await value(leadAgent, "create_cycle", {
			project: PLAN,
			name: "Sprint A",
			startDate: day(-3),
			endDate: day(10),
			goal: "Ship planning",
		});
		expect(cycle).toMatchObject({
			name: "Sprint A",
			status: "current",
			startDate: day(-3),
			endDate: day(10),
			goal: "Ship planning",
			velocity: null,
		});

		const module = await value(leadAgent, "create_module", {
			project: PLAN,
			name: "Billing",
			description: "Invoices and plans",
			lead: "Helper",
			targetDate: "2027-03-31",
		});
		expect(module).toMatchObject({
			name: "Billing",
			description: "Invoices and plans",
			lead: "Helper",
			targetDate: "2027-03-31",
		});

		const item = await value(leadAgent, "create_work_item", {
			project: PLAN,
			title: "Send invoices",
			cycle: "Sprint A",
			module: "Billing",
		});
		expect([item.cycle, item.module]).toEqual(["Sprint A", "Billing"]);
		const [listedCycle] = await value(leadAgent, "list_cycles", {
			project: PLAN,
		});
		expect(listedCycle.progress.total).toBe(1);
		const [listedModule] = await value(leadAgent, "list_modules", {
			project: PLAN,
		});
		expect(listedModule.progress.total).toBe(1);
	});

	test("updates a cycle and a module by name, and null clears fields", async () => {
		await value(leadAgent, "create_cycle", {
			project: PLAN,
			name: "Sprint B",
			startDate: day(20),
			endDate: day(30),
			goal: "Polish",
		});
		const cycle = await value(leadAgent, "update_cycle", {
			project: PLAN,
			cycle: "sprint b",
			name: "Sprint C",
			endDate: day(33),
			goal: null,
		});
		expect(cycle).toMatchObject({
			name: "Sprint C",
			status: "upcoming",
			startDate: day(20),
			endDate: day(33),
			goal: null,
		});

		await value(leadAgent, "create_module", { project: PLAN, name: "Search" });
		const module = await value(leadAgent, "update_module", {
			project: PLAN,
			module: "search",
			lead: "Steward",
			targetDate: "2027-06-30",
		});
		expect(module).toMatchObject({ lead: "Steward", targetDate: "2027-06-30" });
		const cleared = await value(leadAgent, "update_module", {
			project: PLAN,
			module: "Search",
			lead: null,
			targetDate: null,
		});
		expect(cleared).toMatchObject({
			name: "Search",
			lead: null,
			targetDate: null,
		});
	});

	test("creates a label that work items then take by name", async () => {
		const label = await value(leadAgent, "create_label", {
			project: PLAN,
			name: "Backend",
			color: "#3B82F6",
		});
		expect(label).toEqual({ name: "Backend", color: "#3b82f6" });
		const item = await value(leadAgent, "create_work_item", {
			project: PLAN,
			title: "Index invoices",
			labels: ["backend"],
		});
		expect(item.labels).toEqual(["Backend"]);
	});

	test("refuses dates the web app refuses", async () => {
		const backwards = await call(leadAgent, "create_cycle", {
			project: PLAN,
			name: "Backwards",
			startDate: day(60),
			endDate: day(50),
		});
		expect(backwards.isError).toBe(true);
		const outOfRange = await call(leadAgent, "create_cycle", {
			project: PLAN,
			name: "Far",
			startDate: "2101-01-01",
			endDate: "2101-01-05",
		});
		expect(outOfRange.isError).toBe(true);
		expect(outOfRange.text).toContain("Use a date between 1970 and 2100");
		const overlap = await call(leadAgent, "update_cycle", {
			project: PLAN,
			cycle: "Sprint C",
			startDate: day(0),
		});
		expect(overlap.isError).toBe(true);
		const notADay = await call(leadAgent, "update_module", {
			project: PLAN,
			module: "Billing",
			targetDate: "2027-02-30",
		});
		expect(notADay.isError).toBe(true);
		expect(notADay.text).toContain("That isn't a real date");
	});

	test("a module lead must be a project member", async () => {
		const refused = await call(leadAgent, "create_module", {
			project: PLAN,
			name: "Nobody's",
			lead: "Outsider",
		});
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain('No member "Outsider" in MCP2');
	});

	test("a member who isn't a project admin is refused, like on the web", async () => {
		const attempts: [string, Record<string, unknown>][] = [
			[
				"create_cycle",
				{
					project: PLAN,
					name: "Rogue",
					startDate: day(100),
					endDate: day(110),
				},
			],
			["update_cycle", { project: PLAN, cycle: "Sprint A", name: "Rogue" }],
			["create_module", { project: PLAN, name: "Rogue" }],
			["update_module", { project: PLAN, module: "Billing", name: "Rogue" }],
			["create_label", { project: PLAN, name: "Rogue", color: "#000000" }],
		];
		for (const [tool, args] of attempts) {
			const refused = await call(memberAgent, tool, args);
			expect({ tool, isError: refused.isError }).toEqual({
				tool,
				isError: true,
			});
		}
		const cycles = await value(leadAgent, "list_cycles", { project: PLAN });
		expect(cycles.map((cycle: { name: string }) => cycle.name)).toEqual([
			"Sprint A",
			"Sprint C",
		]);
		const modules = await value(leadAgent, "list_modules", { project: PLAN });
		expect(
			modules.map((module: { name: string }) => module.name).sort(),
		).toEqual(["Billing", "Search"]);
		expect(await value(leadAgent, "list_labels", { project: PLAN })).toEqual([
			{ name: "Backend", color: "#3b82f6" },
		]);
	});
});

describe("releases", () => {
	const REL = "MCPR";
	let owner: User;
	let ownerAgent: Client;
	let helper: User;
	let helperAgent: Client;

	beforeAll(async () => {
		owner = await createUser("Rhiannon");
		helper = await createUser("Tamsin");
		ownerAgent = await connect(owner.token, "198.18.5.9");
		helperAgent = await connect(helper.token, "198.18.5.9");
		const workspace = await value(ownerAgent, "create_workspace", {
			name: "Release plans",
		});
		await value(ownerAgent, "create_project", {
			workspace: workspace.id,
			key: REL,
			name: "Releases",
		});
		for (const spaceId of [workspace.id, REL]) {
			await sql`INSERT INTO auth_space_member ${sql({
				id: crypto.randomUUID(),
				spaceId,
				userId: helper.id,
				role: "member",
				createdAt: Date.now(),
			})}`;
		}
	});

	test("lists releases and sets them on items by name", async () => {
		const created = await value(ownerAgent, "create_release", {
			project: REL,
			name: "2.4",
			description: "Spring",
			releaseDate: "2027-04-01",
		});
		expect(created).toEqual({
			name: "2.4",
			status: "unreleased",
			startDate: null,
			releaseDate: "2027-04-01",
			description: "Spring",
		});
		await value(ownerAgent, "create_release", { project: REL, name: "2.5" });
		expect(
			(await value(helperAgent, "list_releases", { project: REL })).map(
				(release: { name: string }) => release.name,
			),
		).toEqual(["2.4", "2.5"]);

		const item = await value(helperAgent, "create_work_item", {
			project: REL,
			title: "Crash on save",
			type: "bug",
			fixReleases: ["2.5"],
			affectsReleases: ["2.4", "2.4"],
		});
		expect([item.fixReleases, item.affectsReleases]).toEqual([
			["2.5"],
			["2.4"],
		]);
		const other = await value(helperAgent, "create_work_item", {
			project: REL,
			title: "No release yet",
		});
		expect([other.fixReleases, other.affectsReleases]).toEqual([[], []]);

		const changed = await value(helperAgent, "update_work_item", {
			key: item.key,
			fixReleases: ["2.4", "2.5"],
		});
		expect([changed.fixReleases, changed.affectsReleases]).toEqual([
			["2.4", "2.5"],
			["2.4"],
		]);
		const listed = async (release: string | null) =>
			(
				await value(helperAgent, "list_work_items", { project: REL, release })
			).items.map((entry: { key: string }) => entry.key);
		expect(await listed("2.4")).toEqual([item.key]);
		expect(await listed(null)).toEqual([other.key]);

		const cleared = await value(helperAgent, "update_work_item", {
			key: item.key,
			affectsReleases: [],
		});
		expect([cleared.fixReleases, cleared.affectsReleases]).toEqual([
			["2.4", "2.5"],
			[],
		]);
	});

	test("an unknown release names the project's releases and changes nothing", async () => {
		const refused = await call(helperAgent, "create_work_item", {
			project: REL,
			title: "Never made",
			fixReleases: ["9.9"],
		});
		expect(refused).toEqual({
			isError: true,
			text: 'No release "9.9" in MCPR. Releases: 2.4, 2.5',
		});
		const filter = await call(helperAgent, "list_work_items", {
			project: REL,
			release: "9.9",
		});
		expect(filter.isError).toBe(true);
		const { items } = await value(helperAgent, "list_work_items", {
			project: REL,
		});
		expect(
			items.some((entry: { title: string }) => entry.title === "Never made"),
		).toBe(false);
	});

	test("update_release renames and marks a release released", async () => {
		const renamed = await value(ownerAgent, "update_release", {
			project: REL,
			release: "2.5",
			name: "2.5.0",
			startDate: "2027-05-01",
		});
		expect(renamed).toMatchObject({ name: "2.5.0", startDate: "2027-05-01" });

		const released = await value(ownerAgent, "update_release", {
			project: REL,
			release: "2.4",
			status: "released",
		});
		expect(released).toMatchObject({
			status: "released",
			releaseDate: "2027-04-01",
		});
		const dated = await value(ownerAgent, "update_release", {
			project: REL,
			release: "2.5.0",
			releaseDate: "2027-06-01",
			status: "released",
		});
		expect(dated).toMatchObject({
			status: "released",
			releaseDate: "2027-06-01",
		});
		const logged = (await sql`
			SELECT json_extract(metadata, '$.name') AS name FROM activity_logs
			WHERE action = 'release.released'
				AND json_extract(metadata, '$.projectId') = ${REL}
			ORDER BY rowid
		`) as { name: string }[];
		expect(logged.map((row) => row.name)).toEqual(["2.4", "2.5.0"]);
	});

	test("a member who isn't a project admin can't change releases", async () => {
		for (const [tool, args] of [
			["create_release", { project: REL, name: "Rogue" }],
			["update_release", { project: REL, release: "2.4", name: "Rogue" }],
		] as const) {
			expect((await call(helperAgent, tool, args)).isError).toBe(true);
		}
		expect(
			(await value(helperAgent, "list_releases", { project: REL })).map(
				(release: { name: string }) => release.name,
			),
		).toEqual(["2.4", "2.5.0"]);
	});
});

describe("setting up a workspace", () => {
	let founder: User;
	let founderAgent: Client;

	beforeAll(async () => {
		founder = await createUser("Founder");
		founderAgent = await connect(founder.token);
	});

	test("creates a workspace and a project to work in", async () => {
		const workspace = await value(founderAgent, "create_workspace", {
			name: "Fresh Start",
		});
		expect(workspace).toEqual({ id: "fresh_start", name: "Fresh Start" });
		expect(await value(founderAgent, "list_workspaces")).toEqual([workspace]);

		const project = await value(founderAgent, "create_project", {
			workspace: workspace.id,
			key: "NEW",
			name: "Brand new",
		});
		expect(project).toEqual({
			key: "NEW",
			name: "Brand new",
			description: "",
			workspace: workspace.id,
			archived: false,
			member: true,
		});
		expect(
			await value(founderAgent, "list_projects", { workspace: workspace.id }),
		).toEqual([project]);
		expect(
			(await founder.client.project.find({ projectId: "NEW" })).access,
		).toBe("public");

		const states = await value(founderAgent, "list_states", { project: "NEW" });
		expect(states.map((state: { name: string }) => state.name)).toEqual([
			"Backlog",
			"Todo",
			"In Progress",
			"Done",
		]);

		const item = await value(founderAgent, "create_work_item", {
			project: "NEW",
			title: "First thing",
		});
		expect(item).toMatchObject({ key: "NEW-1", state: "Backlog" });
	});

	test("a project only goes in a workspace the caller can write to", async () => {
		const result = await call(founderAgent, "create_project", {
			workspace: workspaceId,
			key: "SNK",
			name: "Sneaky",
		});
		expect(result.isError).toBe(true);
		expect(result.text).toMatch(/Forbidden|Not Found/);
		expect(await ada.client.projects.find({ workspaceId })).not.toContainEqual(
			expect.objectContaining({ id: "SNK" }),
		);
	});

	test("a taken project key says the key is taken", async () => {
		const result = await call(agent, "create_project", {
			workspace: workspaceId,
			key: HIDDEN_PROJECT,
			name: "Copycat",
		});
		expect(result.isError).toBe(true);
		expect(result.text).toContain(`The project key ${HIDDEN_PROJECT} is taken`);
		expect(result.text).not.toContain("name");
	});

	test("needs a confirmed email while email is on", async () => {
		const user = await createUser("Unverified");
		await sql`UPDATE auth_user SET emailVerified = 0 WHERE id = ${user.id}`;
		const unverified = await connect(user.token);
		const saved = { ...process.env };
		Object.assign(process.env, {
			SMTP_HOST: "127.0.0.1",
			SMTP_FROM: "smelp <smelp@example.test>",
			APP_URL: "http://smelp.test",
		});
		try {
			const result = await call(unverified, "create_workspace", {
				name: "Not yet",
			});
			expect(result.isError).toBe(true);
			expect(result.text).toContain("Confirm your email address");
		} finally {
			for (const name of ["SMTP_HOST", "SMTP_FROM", "APP_URL"]) {
				if (saved[name] === undefined) delete process.env[name];
				else process.env[name] = saved[name];
			}
		}
	});
});

describe("reading the inbox and an item's activity", () => {
	let reader: User;
	let readerAgent: Client;
	let adaAgent: Client;
	beforeAll(async () => {
		reader = await createUser("Reader");
		for (const spaceId of [workspaceId, PROJECT]) {
			await sql`INSERT INTO auth_space_member ${sql({
				id: crypto.randomUUID(),
				spaceId,
				userId: reader.id,
				role: "member",
				createdAt: Date.now(),
			})}`;
		}
		readerAgent = await connect(reader.token, "198.18.5.4");
		adaAgent = await connect(ada.token, "198.18.5.4");
	});

	test("a mention reaches the token user's inbox, is marked read, and shows in the activity", async () => {
		const { key } = await value(readerAgent, "create_work_item", {
			project: PROJECT,
			title: "Inbox and activity",
		});
		await value(readerAgent, "update_work_item", { key, state: "Todo" });
		await grace.client.comments.create({
			issueId: key,
			body: `@[Reader](user:${reader.id}) can you look at this?`,
		});
		await notificationsIdle();

		const inbox = await value(readerAgent, "list_notifications", {});
		const mention = inbox.notifications.find(
			(n: { key: string; type: string }) =>
				n.key === key && n.type === "mention",
		);
		expect(mention).toMatchObject({
			read: false,
			title: "Inbox and activity",
			actor: "Grace",
			workspace: workspaceId,
			url: `http://smelp.test/${workspaceId}/browse/${key}`,
		});
		expect(inbox.unread).toBeGreaterThanOrEqual(1);
		expect(inbox.notifications[0].read).toBe(false);

		// Nobody else can read or mark it.
		expect(
			(await value(adaAgent, "list_notifications", {})).notifications.some(
				(n: { id: string }) => n.id === mention.id,
			),
		).toBe(false);
		expect(
			(await call(adaAgent, "mark_notification_read", { id: mention.id }))
				.isError,
		).toBe(true);

		const { unread } = await value(readerAgent, "mark_notification_read", {
			id: mention.id,
		});
		expect(unread).toBe(inbox.unread - 1);
		const after = await value(readerAgent, "list_notifications", {
			workspace: workspaceId,
		});
		expect(
			after.notifications.find((n: { id: string }) => n.id === mention.id).read,
		).toBe(true);
		// Read ones come after every unread one.
		const reads = after.notifications.map((n: { read: boolean }) => n.read);
		expect(reads).toEqual([...reads].sort());

		const activity = await value(readerAgent, "list_activity", { key });
		expect(activity.key).toBe(key);
		expect(activity.entries[0]).toMatchObject({
			kind: "comment",
			by: "Grace",
			body: `@[Reader](user:${reader.id}) can you look at this?`,
		});
		expect(activity.entries).toContainEqual(
			expect.objectContaining({
				kind: "change",
				by: "Reader",
				change: "status_changed",
				field: "status",
				to: "Todo",
			}),
		);
		expect(activity.entries.at(-1)).toMatchObject({
			kind: "change",
			change: "created",
		});

		const firstPage = await value(readerAgent, "list_activity", {
			key,
			limit: 1,
		});
		expect(firstPage.entries).toHaveLength(1);
		expect(firstPage.total).toBe(activity.total);
		expect(firstPage.nextOffset).toBe(1);
	});

	test("mark_notification_read with all empties the inbox, and needs id or all", async () => {
		const { key } = await value(adaAgent, "create_work_item", {
			project: PROJECT,
			title: "Assigned to the reader",
		});
		await value(adaAgent, "update_work_item", { key, assignee: "Reader" });
		await notificationsIdle();
		expect(
			(await value(readerAgent, "list_notifications", {})).unread,
		).toBeGreaterThanOrEqual(1);

		expect(
			(await call(readerAgent, "mark_notification_read", {})).isError,
		).toBe(true);
		expect(
			await value(readerAgent, "mark_notification_read", { all: true }),
		).toEqual({ unread: 0 });
		const inbox = await value(readerAgent, "list_notifications", {});
		expect(inbox.unread).toBe(0);
		expect(
			inbox.notifications.some(
				(n: { key: string; type: string }) =>
					n.key === key && n.type === "assigned",
			),
		).toBe(true);
	});
});

describe("reading an item's attachments", () => {
	const IP = "198.18.5.5";
	let readerAgent: Client;
	let key: string;
	beforeAll(async () => {
		readerAgent = await connect(ada.token, IP);
		({ key } = await value(readerAgent, "create_work_item", {
			project: PROJECT,
			title: "Crashes on start",
		}));
	});

	// The way the web app sends a file.
	async function upload(file: File) {
		const boundary = "----smelp-test-boundary";
		const bytes = await new Blob([
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type || "application/octet-stream"}\r\n\r\n`,
			file,
			`\r\n--${boundary}--\r\n`,
		]).arrayBuffer();
		const headers = new Headers(ada.headers);
		headers.set("content-type", `multipart/form-data; boundary=${boundary}`);
		headers.set("content-length", String(bytes.byteLength));
		headers.set("x-smelp-upload", "1");
		const response = await uploadAttachment(
			new Request(`http://localhost/api/attachments?issueId=${key}`, {
				method: "POST",
				headers,
				body: bytes,
			}),
			IP,
		);
		expect(response.status).toBe(201);
		return (await response.json()) as { id: string };
	}

	type Block =
		| { type: "text"; text: string }
		| { type: "image"; data: string; mimeType: string };

	async function read(agentClient: Client, id: string) {
		const result = (await agentClient.callTool({
			name: "read_attachment",
			arguments: { key, id },
		})) as { isError?: boolean; content: Block[] };
		return result;
	}

	test("a log file reads as text", async () => {
		const log = "12:00:01 starting\n12:00:02 panic: nil pointer\n";
		const { id } = await upload(new File([log], "crash.log"));

		const listed = await value(readerAgent, "list_attachments", { key });
		expect(listed).toEqual([
			{
				id,
				name: "crash.log",
				size: log.length,
				contentType: "text/plain",
				uploader: "Ada",
				createdAt: expect.any(String),
				onComment: false,
				downloadUrl: `http://smelp.test/api/attachments/${id}`,
			},
		]);

		const result = await read(readerAgent, id);
		expect(result.isError).toBeFalsy();
		expect(result.content).toHaveLength(2);
		const [details, body] = result.content;
		expect(details?.type === "text" && JSON.parse(details.text)).toEqual(
			listed[0],
		);
		expect(body).toEqual({ type: "text", text: log });
	});

	test("a file over the cap comes back as details only", async () => {
		const { id } = await upload(
			new File(["x".repeat(100 * 1024 + 1)], "huge.log", {
				type: "text/plain",
			}),
		);
		const result = await read(readerAgent, id);
		expect(result.isError).toBeFalsy();
		expect(result.content).toHaveLength(1);
		const details = JSON.parse((result.content[0] as { text: string }).text);
		expect(details).toMatchObject({
			id,
			name: "huge.log",
			size: 100 * 1024 + 1,
			downloadUrl: `http://smelp.test/api/attachments/${id}`,
		});
		expect(details.contentOmitted).toContain("100 KB");
	});

	test("a screenshot comes back as an image and a binary file as details", async () => {
		const png = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
		]);
		const { id: imageId } = await upload(new File([png], "screen.png"));
		const image = await read(readerAgent, imageId);
		expect(image.content[1]).toEqual({
			type: "image",
			data: Buffer.from(png).toString("base64"),
			mimeType: "image/png",
		});

		const { id: binaryId } = await upload(
			new File(
				[Uint8Array.from({ length: 256 }, (_, index) => index)],
				"core.dump",
				{
					type: "application/octet-stream",
				},
			),
		);
		const binary = await read(readerAgent, binaryId);
		expect(binary.content).toHaveLength(1);
		expect(
			JSON.parse((binary.content[0] as { text: string }).text).contentOmitted,
		).toBe("Not a text file or an image");
	});

	test("only someone who can see the item reads them", async () => {
		const { id } = await upload(new File(["secret"], "notes.txt"));
		const intruder = await connect(outsider.token, IP);
		const listed = await call(intruder, "list_attachments", { key });
		expect(listed.isError).toBe(true);
		expect(listed.text).toMatch(/Forbidden|Not Found/);
		const result = await read(intruder, id);
		expect(result.isError).toBe(true);

		const missing = await read(readerAgent, crypto.randomUUID());
		expect(missing.isError).toBe(true);
		expect((missing.content[0] as { text: string }).text).toContain(
			"has no attachment",
		);
	});
});

describe("errors come back as tool errors", () => {
	test("an unknown state lists the valid ones", async () => {
		const result = await call(agent, "create_work_item", {
			project: PROJECT,
			title: "Nowhere",
			state: "Shipping",
		});
		expect(result.isError).toBe(true);
		expect(result.text).toContain("Backlog, Todo, In Progress, Done");
	});

	test("an unknown assignee lists the members", async () => {
		const result = await call(agent, "create_work_item", {
			project: PROJECT,
			title: "Nobody",
			assignee: "Linus",
		});
		expect(result.isError).toBe(true);
		expect(result.text).toContain("Ada");
		expect(result.text).toContain("Grace");
	});

	test("an unknown label names the project's labels", async () => {
		await ada.client.labels.create({
			projectId: PROJECT,
			name: "Triage",
			color: "#336699",
		});
		const refused = await call(agent, "create_work_item", {
			project: PROJECT,
			title: "Half-labelled ghost",
			labels: ["Triage", "nope"],
		});
		expect(refused.isError).toBe(true);
		expect(refused.text).toContain('No label "nope"');
		expect(refused.text).toContain("Triage");
		expect(
			await value(agent, "search_work_items", { query: "Half-labelled ghost" }),
		).toEqual([]);

		const item = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "Labelled later",
		});
		const update = await call(agent, "update_work_item", {
			key: item.key,
			title: "Renamed with a bad label",
			labels: ["nope"],
		});
		expect(update.isError).toBe(true);
		expect(update.text).toContain('No label "nope"');
		expect((await value(agent, "get_work_item", { key: item.key })).title).toBe(
			"Labelled later",
		);
	});

	test("a project with no labels says how to add them", async () => {
		const founder = await createUser("Labeller");
		const founderAgent = await connect(founder.token);
		const workspace = await value(founderAgent, "create_workspace", {
			name: "No labels",
		});
		await value(founderAgent, "create_project", {
			workspace: workspace.id,
			key: "NOL",
			name: "Unlabelled",
		});
		expect(
			await value(founderAgent, "list_labels", { project: "NOL" }),
		).toEqual([]);
		const result = await call(founderAgent, "create_work_item", {
			project: "NOL",
			title: "Tag me",
			labels: ["frontend"],
		});
		expect(result.isError).toBe(true);
		expect(result.text).toContain("NOL has no labels");
	});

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
			["list_labels", { project: HIDDEN_PROJECT }],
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
