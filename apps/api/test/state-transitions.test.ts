import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { mcpResponse } = await import("../src/lib/mcp");
const { githubWebhookResponse } = await import("../src/lib/github-webhook");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "transition_tests";
const PROJECT = "TRN";
const IP = "198.51.100.40";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`trn-${name}-${userCount}@example.test`,
		name,
		`trn-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, { context: { headers, ip: IP } }),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
const state: Record<"Backlog" | "Todo" | "In Progress" | "Done", string> = {
	Backlog: "",
	Todo: "",
	"In Progress": "",
	Done: "",
};

const newItem = async (inState = state.Todo) =>
	member.client.issue.create({
		title: "Item",
		description: "",
		state: inState,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});

// Todo may only go to In Progress; every other state keeps all its moves.
const todoOnlyToInProgress = () => {
	const ids = Object.values(state);
	return ids.flatMap((from) =>
		ids
			.filter((to) => to !== from)
			.filter((to) => from !== state.Todo || to === state["In Progress"])
			.map((to) => ({ from, to })),
	);
};

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	await admin.client.workspace.create({ name: "Transition tests" });
	await admin.client.project.create({
		id: PROJECT,
		name: "Transitions",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	for (const spaceId of [WORKSPACE, PROJECT]) {
		await sql`INSERT INTO auth_space_member ${sql({
			id: crypto.randomUUID(),
			spaceId,
			userId: member.id,
			role: "member",
			createdAt: Date.now(),
		})}`;
	}
	for (const found of await admin.client.states.find({ projectId: PROJECT })) {
		state[found.name as keyof typeof state] = found.id;
	}
});

beforeEach(async () => {
	await admin.client.stateTransitions.set({
		projectId: PROJECT,
		transitions: [],
	});
});

describe("moves between states", () => {
	test("a project without rules allows every move", async () => {
		const item = await newItem();
		const moved = await member.client.issue.update({
			id: item.id,
			state: state.Done,
		});
		expect(moved.state).toBe(state.Done);
	});

	test("only project admins set the rules, and only with the project's states", async () => {
		await expect(
			member.client.stateTransitions.set({
				projectId: PROJECT,
				transitions: todoOnlyToInProgress(),
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			admin.client.stateTransitions.set({
				projectId: PROJECT,
				transitions: [{ from: state.Todo, to: "elsewhere" }],
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	test("a restricted move is refused for members and admins, naming the allowed states", async () => {
		await admin.client.stateTransitions.set({
			projectId: PROJECT,
			transitions: todoOnlyToInProgress(),
		});
		expect(
			await member.client.stateTransitions.find({ projectId: PROJECT }),
		).toHaveLength(todoOnlyToInProgress().length);

		const item = await newItem();
		for (const user of [member, admin]) {
			const refused = user.client.issue.update({
				id: item.id,
				state: state.Done,
			});
			await expect(refused).rejects.toMatchObject({
				code: "BAD_REQUEST",
				message: expect.stringContaining("it can move to: In Progress."),
				data: { allowedStates: ["In Progress"] },
			});
		}
		// An edit that leaves the state alone still goes through.
		await member.client.issue.update({ id: item.id, title: "Renamed" });

		const started = await member.client.issue.update({
			id: item.id,
			state: state["In Progress"],
		});
		expect(started.state).toBe(state["In Progress"]);
		const done = await member.client.issue.update({
			id: item.id,
			state: state.Done,
		});
		expect(done.state).toBe(state.Done);
	});

	test("a bulk edit is refused whole when one item can't make the move", async () => {
		await admin.client.stateTransitions.set({
			projectId: PROJECT,
			transitions: todoOnlyToInProgress(),
		});
		const free = await newItem(state.Backlog);
		const stuck = await newItem(state.Todo);
		await expect(
			member.client.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [free.id, stuck.id],
				state: state.Done,
			}),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: expect.stringContaining(stuck.id),
		});
		const [after] = (await sql`
			SELECT state FROM issue WHERE id = ${free.id}
		`) as { state: string }[];
		expect(after?.state).toBe(state.Backlog);
	});

	test("deleting a state removes its moves", async () => {
		const extra = await admin.client.state.create({
			projectId: PROJECT,
			name: "Review",
			color: "#123456",
			group: "started",
		});
		await admin.client.stateTransitions.set({
			projectId: PROJECT,
			transitions: [
				{ from: state.Todo, to: extra.id },
				{ from: extra.id, to: state.Done },
				{ from: state.Todo, to: state["In Progress"] },
			],
		});
		await admin.client.state.delete({
			id: extra.id,
			moveToStateId: state.Todo,
		});
		expect(
			await admin.client.stateTransitions.find({ projectId: PROJECT }),
		).toEqual([{ from: state.Todo, to: state["In Progress"] }]);
	});

	test("a state added to a restricted project can move to and from every other state", async () => {
		await admin.client.stateTransitions.set({
			projectId: PROJECT,
			transitions: todoOnlyToInProgress(),
		});
		const before = todoOnlyToInProgress().length;
		const review = await admin.client.state.create({
			projectId: PROJECT,
			name: "QA",
			color: "#123456",
			group: "started",
		});
		const moves = await admin.client.stateTransitions.find({
			projectId: PROJECT,
		});
		const others = Object.values(state);
		expect(moves).toHaveLength(before + others.length * 2);
		for (const id of others) {
			expect(moves).toContainEqual({ from: id, to: review.id });
			expect(moves).toContainEqual({ from: review.id, to: id });
		}
		// Todo's own limit stands; only the new state was added to it.
		expect(moves.filter((move) => move.from === state.Todo)).toEqual([
			{ from: state.Todo, to: state["In Progress"] },
			{ from: state.Todo, to: review.id },
		]);

		const item = await newItem();
		const moved = await member.client.issue.update({
			id: item.id,
			state: review.id,
		});
		expect(moved.state).toBe(review.id);
		await admin.client.state.delete({
			id: review.id,
			moveToStateId: state.Todo,
		});
	});

	test("a state added to a project without rules leaves it without rules", async () => {
		const extra = await admin.client.state.create({
			projectId: PROJECT,
			name: "Staging",
			color: "#123456",
			group: "started",
		});
		expect(
			await admin.client.stateTransitions.find({ projectId: PROJECT }),
		).toEqual([]);
		await admin.client.state.delete({
			id: extra.id,
			moveToStateId: state.Todo,
		});
	});

	test("update_work_item's error names the states the item can move to", async () => {
		const { token } = await member.client.apiTokens.create({
			name: "Agent",
			expiresInDays: null,
		});
		const agent = new Client({ name: "test-agent", version: "1.0.0" });
		await agent.connect(
			new StreamableHTTPClientTransport(new URL("http://smelp.test/mcp"), {
				requestInit: { headers: { authorization: `Bearer ${token}` } },
				fetch: (url, init) => mcpResponse(new Request(String(url), init), IP),
			}),
		);
		await admin.client.stateTransitions.set({
			projectId: PROJECT,
			transitions: todoOnlyToInProgress(),
		});
		const item = await newItem();
		const result = (await agent.callTool({
			name: "update_work_item",
			arguments: { key: item.id, state: "Done" },
		})) as { isError?: boolean; content: { text: string }[] };
		await agent.close();
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toContain("it can move to: In Progress");
	});

	test("a merged pull request leaves an item where it is when the move isn't allowed, and says so", async () => {
		const secret = "transition-secret";
		const connectionId = crypto.randomUUID();
		await sql`INSERT INTO project_github_repo ${sql({
			id: connectionId,
			projectId: PROJECT,
			provider: "github",
			baseUrl: null,
			repo: "acme/app",
			secret,
			createdBy: admin.id,
			createdAt: Date.now(),
			openedStateId: null,
			mergedStateId: state.Done,
		})}`;
		await admin.client.stateTransitions.set({
			projectId: PROJECT,
			transitions: todoOnlyToInProgress(),
		});
		const item = await newItem();

		const body = JSON.stringify({
			action: "closed",
			repository: {
				full_name: "acme/app",
				html_url: "https://github.com/acme/app",
			},
			sender: { login: "octocat" },
			pull_request: {
				number: 7,
				title: `Fixes ${item.id}`,
				body: null,
				html_url: "https://github.com/acme/app/pull/7",
				state: "closed",
				merged_at: new Date().toISOString(),
				user: { login: "octocat" },
				head: { ref: "fix" },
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

		const after = await member.client.issue.find({ issueId: item.id });
		expect(after.state).toBe(state.Todo);
		await Bun.sleep(20);
		const activity = await member.client.activity.findForIssue({
			issueId: item.id,
		});
		expect(activity).toContainEqual(
			expect.objectContaining({
				action: "issue.status_change_skipped",
				oldValue: state.Todo,
				newValue: state.Done,
				actorName: "octocat",
			}),
		);
	});
});
