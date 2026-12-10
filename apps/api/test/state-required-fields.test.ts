import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { router } = await import("../src/router");
const { mcpResponse } = await import("../src/lib/mcp");
const { DB } = await import("@smelp/db");
const { eventBus } = await import("@smelp/events");
const { githubWebhookResponse } = await import("../src/lib/github-webhook");
const { projectFullExportResponse } = await import("../src/lib/project-export");

const sql = new DB().sqlite;

const auth = new Auth();
const WORKSPACE = "required_fields_tests";
const PROJECT = "REQ";
const ENDPOINT = "http://smelp.test/mcp";

const clientFor = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.21" } });

let client: ReturnType<typeof clientFor>;
let cookie: Headers;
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
	cookie = new Headers({ cookie: `auth_session=${session.authSessionToken}` });
	client = clientFor(cookie);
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

// Automatic moves skip and log, like a move the project's allowed moves refuse.
// Structural ways in (another project, a copy, a deleted state, an accepted
// report) let the item in, and the fields apply to its next move.
describe("other ways into a state with required fields", () => {
	let ready: string;
	const stateOf = async (id: string) =>
		(await client.issue.find({ issueId: id })).state;

	beforeAll(async () => {
		ready = (
			await client.state.create({
				projectId: PROJECT,
				name: "Ready",
				color: "#22c55e",
				group: "started",
			})
		).id;
		await client.state.setRequiredFields({
			id: ready,
			requiredFields: ["assignee"],
		});
	});

	test("an automation rule skips the move and logs what's missing", async () => {
		const rule = await client.automationRules.create({
			projectId: PROJECT,
			name: "Ready at once",
			trigger: { type: "item_created" },
			actions: [{ type: "set_state", stateId: ready }],
		});
		try {
			const item = await create({});
			await eventBus.drain();
			expect(await stateOf(item.id)).toBe(todo);
			const runs = await client.automationRules.runs({
				projectId: PROJECT,
				ruleId: rule.id,
			});
			expect(runs.items).toContainEqual(
				expect.objectContaining({
					issueId: item.id,
					outcome: "error",
					error: `${item.id} needs an assignee to move to Ready.`,
				}),
			);

			const assigned = await create({ assignee: userId });
			await eventBus.drain();
			expect(await stateOf(assigned.id)).toBe(ready);
		} finally {
			await client.automationRules.delete({ id: rule.id });
		}
	});

	test("a merged pull request skips the move until the item has them", async () => {
		const secret = "required-secret";
		const connectionId = crypto.randomUUID();
		await sql`INSERT INTO project_github_repo ${sql({
			id: connectionId,
			projectId: PROJECT,
			provider: "github",
			baseUrl: null,
			repo: "acme/required",
			secret,
			createdBy: userId,
			createdAt: Date.now(),
			openedStateId: null,
			mergedStateId: ready,
		})}`;
		const item = await create({});
		const merge = async (number: number) => {
			const body = JSON.stringify({
				action: "closed",
				repository: {
					full_name: "acme/required",
					html_url: "https://github.com/acme/required",
				},
				sender: { login: "octocat" },
				pull_request: {
					number,
					title: `Fixes ${item.id}`,
					body: null,
					html_url: `https://github.com/acme/required/pull/${number}`,
					state: "closed",
					merged_at: new Date().toISOString(),
					user: { login: "octocat" },
					head: { ref: `fix-${number}` },
				},
			});
			const signature = createHmac("sha256", secret).update(body).digest("hex");
			const response = await githubWebhookResponse(
				new Request(`http://smelp.test/api/github/webhook/${connectionId}`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-github-event": "pull_request",
						"x-hub-signature-256": `sha256=${signature}`,
					},
					body,
				}),
				connectionId,
			);
			expect(response.status).toBe(200);
			await eventBus.drain();
			return stateOf(item.id);
		};

		expect(await merge(1)).toBe(todo);
		expect(
			await client.activity.findForIssue({ issueId: item.id }),
		).toContainEqual(
			expect.objectContaining({
				action: "issue.status_change_skipped",
				newValue: ready,
			}),
		);
		await client.issue.update({ id: item.id, assignee: userId });
		expect(await merge(2)).toBe(ready);
	});

	test("moving to another project lets the item in", async () => {
		await client.project.create({
			id: "REQB",
			name: "Required B",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const targetTodo = (await client.states.find({ projectId: "REQB" })).find(
			(state) => state.group === "unstarted",
		);
		if (!targetTodo) throw new Error("Missing Todo");
		await client.state.setRequiredFields({
			id: targetTodo.id,
			requiredFields: ["assignee", "cycle"],
		});
		const item = await create({});
		const moved = await client.issue.move({ id: item.id, projectId: "REQB" });
		expect(await stateOf(moved.id)).toBe(targetTodo.id);
	});

	test("a copy lands in the default state without them", async () => {
		const states = await client.states.find({ projectId: PROJECT });
		const fallback = states.find((state) => state.isDefault);
		if (!fallback) throw new Error("No default state");
		const item = await create({ assignee: userId });
		await client.state.setRequiredFields({
			id: fallback.id,
			requiredFields: ["assignee"],
		});
		try {
			const copy = await client.issue.duplicate({ id: item.id });
			expect(copy).toMatchObject({ state: fallback.id, assignee: null });
		} finally {
			await client.state.setRequiredFields({
				id: fallback.id,
				requiredFields: [],
			});
		}
	});

	test("deleting a state moves its items in without them", async () => {
		const doomed = await client.state.create({
			projectId: PROJECT,
			name: "Doomed",
			color: "#ef4444",
			group: "started",
		});
		const item = await create({ state: doomed.id });
		await client.state.delete({ id: doomed.id, moveToStateId: ready });
		expect(await stateOf(item.id)).toBe(ready);
	});

	test("accepting an intake report lands it in the backlog without them", async () => {
		const backlog = (await client.states.find({ projectId: PROJECT })).find(
			(state) => state.group === "backlog",
		);
		if (!backlog) throw new Error("No backlog state");
		await client.state.setRequiredFields({
			id: backlog.id,
			requiredFields: ["assignee", "label"],
		});
		try {
			const reportId = crypto.randomUUID();
			await sql`INSERT INTO intake_report ${sql({
				id: reportId,
				projectId: PROJECT,
				reporterId: null,
				title: "Something broke",
				description: "",
				status: "pending",
				issueId: null,
				reviewedBy: null,
				reviewedAt: null,
				createdAt: Date.now(),
			})}`;
			const accepted = await client.intake.accept({ id: reportId });
			expect(await stateOf(accepted.issueId)).toBe(backlog.id);
			// A person creating an item there still has to give them.
			await expect(create({ state: backlog.id })).rejects.toMatchObject({
				code: "BAD_REQUEST",
			});
		} finally {
			await client.state.setRequiredFields({
				id: backlog.id,
				requiredFields: [],
			});
		}
	});

	test("the project export lists each state's required fields", async () => {
		const response = await projectFullExportResponse(
			new Request(`http://smelp.test/api/projects/${PROJECT}/full-export`, {
				headers: cookie,
			}),
			PROJECT,
		);
		const exported = (await response.json()) as {
			states: { name: string; requiredFields: string[] }[];
		};
		expect(
			exported.states.find((state) => state.name === "Ready")?.requiredFields,
		).toEqual(["assignee"]);
		expect(
			exported.states.find((state) => state.name === "Todo")?.requiredFields,
		).toEqual([]);
	});
});
