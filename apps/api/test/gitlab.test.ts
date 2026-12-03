import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { router } = await import("../src/router");
const { githubWebhookResponse, gitlabWebhookResponse } = await import(
	"../src/lib/github-webhook"
);
const { notificationsIdle } = await import("../src/lib/notifications");
const { chatMessage } = await import("../src/lib/webhook-formats");
const { DB } = await import("@smelp/db");

const sql = new DB().sqlite;

const auth = new Auth();

const WORKSPACE = "gitlab_tests";
const PROJECT = "GLB";
const REPO = "smelp-group/apps/smelp-test";
const REPO_URL = `https://gitlab.example.test/${REPO}`;

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

const clientWith = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.13" } });

let client: ReturnType<typeof clientWith>;
let stateId: string;
let connectionId: string;
let secret: string;

const project = { path_with_namespace: REPO, web_url: REPO_URL };
const user = { name: "Tanuki", username: "tanuki" };

async function deliver(
	payload: unknown,
	{
		token = secret,
		id = connectionId,
	}: { token?: string | null; id?: string } = {},
) {
	const headers = new Headers({
		"content-type": "application/json",
		"x-gitlab-event":
			(payload as { object_kind?: string }).object_kind === "push"
				? "Push Hook"
				: "Merge Request Hook",
	});
	if (token !== null) headers.set("x-gitlab-token", token);
	return gitlabWebhookResponse(
		new Request(`http://localhost/api/gitlab/webhook/${id}`, {
			method: "POST",
			headers,
			body: JSON.stringify(payload),
		}),
		id,
	);
}

const push = (item: string, sha = "c".repeat(40)) => ({
	object_kind: "push",
	event_name: "push",
	before: "0".repeat(40),
	after: sha,
	ref: `refs/heads/${item.toLowerCase()}-board`,
	user_name: user.name,
	user_username: user.username,
	project,
	commits: [
		{
			id: sha,
			message: `Fix the board for ${item}\n\nLonger explanation.`,
			title: `Fix the board for ${item}`,
			url: `${REPO_URL}/-/commit/${sha}`,
			author: { name: "Tanuki", email: "tanuki@example.test" },
		},
	],
	total_commits_count: 1,
});

const mergeRequest = (
	item: string,
	overrides: Partial<{
		action: string;
		state: string;
		iid: number;
		description: string;
	}> = {},
) => {
	const iid = overrides.iid ?? 5;
	return {
		object_kind: "merge_request",
		event_type: "merge_request",
		user,
		project,
		object_attributes: {
			id: 1000 + iid,
			iid,
			title: "Fix the board",
			description: overrides.description ?? `Closes ${item}`,
			url: `${REPO_URL}/-/merge_requests/${iid}`,
			state: overrides.state ?? "opened",
			action: overrides.action ?? "open",
			source_branch: "feature/board",
			target_branch: "main",
			author_id: 1,
		},
	};
};

async function newItem() {
	const item = await client.issue.create({
		title: "Linked from GitLab",
		description: "",
		state: stateId,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});
	return item.id;
}

const refs = (issueId: string) => client.githubRefs.find({ issueId });

beforeAll(async () => {
	const { session } = await auth.signUp(
		"gl-admin@example.test",
		"admin",
		"gl-admin",
		"correct-horse-battery",
	);
	client = clientWith(
		new Headers({ cookie: `auth_session=${session.authSessionToken}` }),
	);
	await client.workspace.create({ name: "GitLab tests" });
	await client.project.create({
		id: PROJECT,
		name: "GitLab",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	stateId = (await client.states.find({ projectId: PROJECT }))[0]?.id ?? "";

	const connection = await client.githubRepo.connect({
		projectId: PROJECT,
		provider: "gitlab",
		repo: ` ${REPO_URL}/-/tree/main `,
	});
	connectionId = connection.id;
	secret = connection.secret;
});

describe("connecting a GitLab project", () => {
	test("gives a GitLab webhook address, and takes the path from a pasted address", async () => {
		expect(await client.githubRepo.list({ projectId: PROJECT })).toEqual([
			expect.objectContaining({
				id: connectionId,
				provider: "gitlab",
				baseUrl: "https://gitlab.example.test",
				repo: REPO,
				webUrl: REPO_URL,
				webhookPath: `/api/gitlab/webhook/${connectionId}`,
			}),
		]);
	});

	test("defaults to gitlab.com, and reads a project under a self-managed GitLab's path", async () => {
		const onGitlabCom = await client.githubRepo.connect({
			projectId: PROJECT,
			provider: "gitlab",
			repo: "tanuki/website",
		});
		expect(onGitlabCom).toMatchObject({
			baseUrl: "https://gitlab.com",
			webUrl: "https://gitlab.com/tanuki/website",
		});
		const underPath = await client.githubRepo.connect({
			projectId: PROJECT,
			provider: "gitlab",
			baseUrl: "https://git.example.test/gitlab/",
			repo: "https://git.example.test/gitlab/team/app.git",
		});
		expect(underPath).toMatchObject({
			baseUrl: "https://git.example.test/gitlab",
			repo: "team/app",
		});
		for (const { id } of [onGitlabCom, underPath]) {
			await client.githubRepo.disconnect({ connectionId: id });
		}
	});

	test("refuses a path without a group", async () => {
		await expectCode(
			client.githubRepo.connect({
				projectId: PROJECT,
				provider: "gitlab",
				repo: "just-a-project",
			}),
			"BAD_REQUEST",
		);
	});
});

describe("GitLab deliveries", () => {
	test("link a push's branch and commit, and a merge request, to the item they mention", async () => {
		const item = await newItem();
		const sha = "d".repeat(40);
		expect((await deliver(push(item, sha))).status).toBe(200);
		expect((await deliver(mergeRequest(item))).status).toBe(200);

		const linked = await refs(item);
		expect(linked.map(({ kind, ref }) => [kind, ref])).toEqual([
			["pull_request", "5"],
			["branch", `${item.toLowerCase()}-board`],
			["commit", sha],
		]);
		expect(linked.every((ref) => ref.provider === "gitlab")).toBe(true);
		expect(linked[0]).toMatchObject({
			repo: REPO,
			title: "Fix the board",
			url: `${REPO_URL}/-/merge_requests/5`,
			state: "open",
			author: "tanuki",
		});
		expect(linked[1]).toMatchObject({
			url: `${REPO_URL}/-/tree/${item.toLowerCase()}-board`,
			author: "tanuki",
		});
		expect(linked[2]).toMatchObject({
			title: `Fix the board for ${item}`,
			url: `${REPO_URL}/-/commit/${sha}`,
			author: "Tanuki",
		});
	});

	test("a merge request moving an item by a state rule tells watchers the GitLab user did it", async () => {
		const done = (await client.states.find({ projectId: PROJECT })).find(
			(state) => state.name === "Done",
		);
		expect(done).toBeDefined();
		await client.githubRepo.updateStateRules({
			connectionId,
			openedStateId: null,
			mergedStateId: done?.id ?? null,
		});
		try {
			const item = await newItem();
			await deliver(
				mergeRequest(item, { iid: 9, action: "merge", state: "merged" }),
			);
			expect((await client.issue.find({ issueId: item })).state).toBe(
				done?.id ?? "",
			);

			await notificationsIdle();
			const { notifications } = await client.notifications.find({
				workspaceId: WORKSPACE,
			});
			expect(
				notifications.find((notification) => notification.issueId === item),
			).toMatchObject({
				type: "status_changed",
				actorId: null,
				actorName: "tanuki",
			});

			// A chat webhook names the forge the move came from.
			const logged = (
				await sql`
				SELECT metadata FROM activity_logs
				WHERE entityId = ${item} AND action = 'status_changed'
			`
			)[0] as { metadata: string };
			const message = await chatMessage(
				{
					type: "issue.status_changed",
					workspaceId: WORKSPACE,
					actorId: null,
					entityId: item,
					payload: JSON.parse(logged.metadata),
				},
				"https://smelp.example.test",
			);
			expect(message.actor).toBe("tanuki on GitLab");
		} finally {
			await client.githubRepo.updateStateRules({
				connectionId,
				openedStateId: null,
				mergedStateId: null,
			});
		}
	});

	test("log a merged merge request as GitLab's, with its ! number", async () => {
		const item = await newItem();
		await deliver(
			mergeRequest(item, { iid: 12, action: "merge", state: "merged" }),
		);

		const activity = await client.activity.findForIssue({ issueId: item });
		expect(
			activity
				.filter((entry) => entry.action.startsWith("issue.pull_request"))
				.map(({ action, newValue, provider }) => [action, newValue, provider]),
		).toEqual([
			["issue.pull_request_linked", "12", "gitlab"],
			["issue.pull_request_merged", "12", "gitlab"],
		]);

		const { events } = await client.activity.findWorkspace({
			workspaceId: WORKSPACE,
		});
		expect(
			events.find(
				(event) =>
					event.issue?.id === item &&
					event.type === "issue.pull_request_merged",
			)?.details,
		).toEqual({ name: "12", provider: "gitlab" });

		const logged = (
			await sql`
			SELECT metadata FROM activity_logs
			WHERE entityId = ${item} AND action = 'issue.pull_request_merged'
		`
		)[0] as { metadata: string };
		const message = await chatMessage(
			{
				type: "issue.pull_request_merged",
				workspaceId: WORKSPACE,
				actorId: null,
				entityId: item,
				payload: JSON.parse(logged.metadata),
			},
			"https://smelp.example.test",
		);
		expect(message).toMatchObject({
			actor: "tanuki on GitLab",
			action: `merged merge request ${REPO}!12 for`,
		});
	});

	test("map merge request states to open, merged and closed", async () => {
		const item = await newItem();
		const stateOf = async () => (await refs(item))[0]?.state;

		await deliver(mergeRequest(item, { iid: 6 }));
		expect(await stateOf()).toBe("open");
		await deliver(
			mergeRequest(item, { iid: 6, action: "close", state: "closed" }),
		);
		expect(await stateOf()).toBe("closed");
		await deliver(mergeRequest(item, { iid: 6, action: "reopen" }));
		expect(await stateOf()).toBe("open");
		await deliver(
			mergeRequest(item, { iid: 6, action: "merge", state: "merged" }),
		);
		expect(await stateOf()).toBe("merged");
		// An update to the merged request doesn't forget who opened it.
		await deliver(
			mergeRequest(item, { iid: 6, action: "update", state: "merged" }),
		);
		expect((await refs(item))[0]).toMatchObject({
			state: "merged",
			author: "tanuki",
		});
	});

	test("refuse a wrong or missing token", async () => {
		const item = await newItem();
		expect((await deliver(push(item), { token: "wrong" })).status).toBe(401);
		expect((await deliver(push(item), { token: null })).status).toBe(401);
		expect((await deliver(push(item), { token: `${secret}x` })).status).toBe(
			401,
		);
		expect(await refs(item)).toEqual([]);
	});

	test("ignore a deleted branch, approvals and another project", async () => {
		const item = await newItem();
		const deleted = { ...push(item), after: "0".repeat(40), commits: [] };
		expect((await deliver(deleted)).status).toBe(200);
		await deliver(mergeRequest(item, { iid: 7, action: "approved" }));
		await deliver({
			...push(item),
			project: { path_with_namespace: "other/repo", web_url: REPO_URL },
		});
		expect(await refs(item)).toEqual([]);
	});

	test("answer only at GitLab's address, and GitHub's refuses the connection", async () => {
		expect(
			(await deliver(push("GLB-1"), { id: crypto.randomUUID() })).status,
		).toBe(404);

		const body = JSON.stringify({ zen: "Keep it simple." });
		const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
		const response = await githubWebhookResponse(
			new Request(`http://localhost/api/github/webhook/${connectionId}`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-github-event": "ping",
					"x-hub-signature-256": signature,
				},
				body,
			}),
			connectionId,
		);
		expect(response.status).toBe(404);
	});
});

describe("forge_provider_on_refs migration", () => {
	test("gives existing refs and pull request events their connection's forge", () => {
		const migration = readdirSync("migrations").find((name) =>
			name.endsWith("_forge_provider_on_refs.sql"),
		);
		const db = new Database(":memory:");
		db.run("CREATE TABLE issue (id TEXT PRIMARY KEY, projectId TEXT)");
		db.run(
			"CREATE TABLE project_github_repo (projectId TEXT, provider TEXT, repo TEXT)",
		);
		db.run("CREATE TABLE issue_github_ref (issueId TEXT, repo TEXT)");
		db.run("CREATE TABLE activity_logs (id TEXT, action TEXT, metadata TEXT)");
		db.run("INSERT INTO issue VALUES ('GL-1', 'GL'), ('GH-1', 'GH')");
		db.run(
			"INSERT INTO project_github_repo VALUES ('GL', 'gitlab', 'Group/App'), ('GH', 'github', 'o/r')",
		);
		db.run(
			"INSERT INTO issue_github_ref VALUES ('GL-1', 'group/app'), ('GH-1', 'o/r'), ('GL-1', 'gone/repo')",
		);
		db.run(
			`INSERT INTO activity_logs VALUES
				('a', 'issue.pull_request_merged', '{"projectId":"GL","repo":"group/app"}'),
				('b', 'issue.pull_request_linked', '{"projectId":"GL","repo":"gone/repo"}'),
				('c', 'issue.created', '{"projectId":"GL","repo":"group/app"}')`,
		);
		db.run(readFileSync(`migrations/${migration}`, "utf8"));

		expect(
			db.query("SELECT repo, provider FROM issue_github_ref").all(),
		).toEqual([
			{ repo: "group/app", provider: "gitlab" },
			{ repo: "o/r", provider: "github" },
			{ repo: "gone/repo", provider: "github" },
		]);
		expect(
			db
				.query(
					"SELECT id, json_extract(metadata, '$.provider') AS provider FROM activity_logs",
				)
				.all(),
		).toEqual([
			{ id: "a", provider: "gitlab" },
			{ id: "b", provider: null },
			{ id: "c", provider: null },
		]);
	});
});
