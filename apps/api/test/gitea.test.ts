import { beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { router } = await import("../src/router");
const { giteaWebhookResponse, githubWebhookResponse } = await import(
	"../src/lib/github-webhook"
);
const { notificationsIdle } = await import("../src/lib/notifications");

const auth = new Auth();

const WORKSPACE = "gitea_tests";
const PROJECT = "GTE";
// A LAN forge without TLS, served under a path.
const BASE_URL = "http://git.example.test/forge";
const REPO = "home_lab/smelp.test";
const REPO_URL = `${BASE_URL}/${REPO}`;

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

const clientWith = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.13" } });

async function createUser(name: string) {
	const { session, user } = await auth.signUp(
		`gitea-${name}@example.test`,
		name,
		`gitea-${name}`,
		"correct-horse-battery",
	);
	return {
		id: user.id,
		client: clientWith(
			new Headers({ cookie: `auth_session=${session.authSessionToken}` }),
		),
	};
}

let admin: Awaited<ReturnType<typeof createUser>>;
let stateId: string;
let connectionId: string;
let secret: string;

const repository = {
	id: 7,
	name: "smelp.test",
	full_name: REPO,
	html_url: REPO_URL,
	private: false,
};
const sender = { id: 1, login: "forgejo-user", username: "forgejo-user" };

const hmac = (body: string, key: string) =>
	createHmac("sha256", key).update(body).digest("hex");

/** Posts a delivery the way Forgejo does, with its headers next to Gitea's. */
async function deliver(
	event: string,
	payload: unknown,
	{
		id = connectionId,
		key = secret,
		headers: extra = {},
		forge = "forgejo",
	}: {
		id?: string;
		key?: string;
		headers?: Record<string, string>;
		forge?: "forgejo" | "gitea";
	} = {},
) {
	const body = JSON.stringify(payload);
	const signature = hmac(body, key);
	const headers = new Headers({
		"content-type": "application/json",
		"x-gitea-event": event,
		"x-gitea-signature": signature,
		"x-gitea-delivery": crypto.randomUUID(),
		...(forge === "forgejo"
			? { "x-forgejo-event": event, "x-forgejo-signature": signature }
			: {}),
		...extra,
	});
	return giteaWebhookResponse(
		new Request(`http://localhost/api/gitea/webhook/${id}`, {
			method: "POST",
			headers,
			body,
		}),
		id,
	);
}

async function newItem() {
	const item = await admin.client.issue.create({
		title: "Linked from Forgejo",
		description: "",
		state: stateId,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});
	return item.id;
}

const refs = (issueId: string) => admin.client.githubRefs.find({ issueId });

function pullRequest(
	key: string,
	{
		action = "opened",
		number = 5,
		merged = false,
	}: { action?: string; number?: number; merged?: boolean } = {},
) {
	return {
		action,
		number,
		pull_request: {
			id: 99,
			number,
			title: "Show cycles on the board",
			body: `Fixes ${key}`,
			html_url: `${REPO_URL}/pulls/${number}`,
			state: merged ? "closed" : "open",
			merged,
			merged_at: merged ? "2026-12-03T10:00:00Z" : null,
			user: { id: 2, login: "pr-author", username: "pr-author" },
			head: { ref: "feature/cycles", sha: "abc" },
			base: { ref: "main", sha: "def" },
		},
		repository,
		sender,
	};
}

beforeAll(async () => {
	admin = await createUser("admin");
	await admin.client.workspace.create({ name: "Gitea tests" });
	await admin.client.project.create({
		id: PROJECT,
		name: "Gitea",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	stateId =
		(await admin.client.states.find({ projectId: PROJECT }))[0]?.id ?? "";

	const connection = await admin.client.githubRepo.connect({
		projectId: PROJECT,
		provider: "gitea",
		baseUrl: `${BASE_URL}/`,
		repo: `${REPO_URL}.git`,
	});
	connectionId = connection.id;
	secret = connection.secret;
});

describe("connecting a Gitea or Forgejo repository", () => {
	test("keeps the forge's address and gives its own webhook address", async () => {
		expect(await admin.client.githubRepo.list({ projectId: PROJECT })).toEqual([
			{
				id: connectionId,
				provider: "gitea",
				baseUrl: BASE_URL,
				repo: REPO,
				webUrl: REPO_URL,
				webhookPath: `/api/gitea/webhook/${connectionId}`,
				createdAt: expect.any(Number),
				openedStateId: null,
				mergedStateId: null,
			},
		]);
		expect(secret).toMatch(/^[0-9a-f]{64}$/);
	});

	test("refuses a missing or malformed forge address", async () => {
		for (const baseUrl of [
			"git.example.test",
			"ftp://git.example.test",
			"https://user:pass@git.example.test",
		]) {
			await expectCode(
				admin.client.githubRepo.connect({
					projectId: PROJECT,
					provider: "gitea",
					baseUrl,
					repo: "home_lab/other",
				}),
				"BAD_REQUEST",
			);
		}
		await expectCode(
			admin.client.githubRepo.connect({
				projectId: PROJECT,
				provider: "gitea",
				repo: "home_lab/other",
			} as never),
			"BAD_REQUEST",
		);
	});
});

describe("Forgejo deliveries", () => {
	test("a signed push links its commits and branch to the item they name", async () => {
		const item = await newItem();
		const sha = "1".repeat(40);
		const response = await deliver("push", {
			ref: `refs/heads/${item.toLowerCase()}-cycles`,
			before: "0".repeat(40),
			after: sha,
			compare_url: `${REPO_URL}/compare/abc...def`,
			commits: [
				{
					id: sha,
					message: `${item} show cycles\n\nDetails.`,
					url: `${REPO_URL}/commit/${sha}`,
					author: {
						name: "Forgejo User",
						email: "user@example.test",
						username: "",
					},
					committer: {
						name: "Forgejo User",
						email: "user@example.test",
						username: "",
					},
					timestamp: "2026-12-03T10:00:00Z",
				},
			],
			total_commits: 1,
			repository,
			pusher: sender,
			sender,
		});
		expect(response.status).toBe(200);
		expect(await refs(item)).toEqual([
			expect.objectContaining({
				kind: "branch",
				repo: REPO,
				ref: `${item.toLowerCase()}-cycles`,
				url: `${REPO_URL}/src/branch/${item.toLowerCase()}-cycles`,
				author: "forgejo-user",
			}),
			expect.objectContaining({
				kind: "commit",
				ref: sha,
				title: `${item} show cycles`,
				url: `${REPO_URL}/commit/${sha}`,
				author: "Forgejo User",
			}),
		]);
	});

	test("a pull request links when it opens, follows new pushes and shows its merge", async () => {
		const item = await newItem();
		expect((await deliver("pull_request", pullRequest(item))).status).toBe(200);
		expect(
			(
				await deliver(
					"pull_request",
					pullRequest(item, { action: "synchronized" }),
				)
			).status,
		).toBe(200);
		expect(await refs(item)).toEqual([
			expect.objectContaining({
				kind: "pull_request",
				ref: "5",
				title: "Show cycles on the board",
				url: `${REPO_URL}/pulls/5`,
				state: "open",
				author: "pr-author",
			}),
		]);

		await deliver(
			"pull_request",
			pullRequest(item, { action: "closed", merged: true }),
		);
		expect((await refs(item)).map((ref) => ref.state)).toEqual(["merged"]);
	});

	test("a merge moving an item by a state rule tells watchers the Forgejo user did it", async () => {
		const done = (await admin.client.states.find({ projectId: PROJECT })).find(
			(state) => state.name === "Done",
		);
		expect(done).toBeDefined();
		await admin.client.githubRepo.updateStateRules({
			connectionId,
			openedStateId: null,
			mergedStateId: done?.id ?? null,
		});
		try {
			const item = await newItem();
			await deliver(
				"pull_request",
				pullRequest(item, { action: "closed", number: 9, merged: true }),
			);
			expect((await admin.client.issue.find({ issueId: item })).state).toBe(
				done?.id ?? "",
			);

			await notificationsIdle();
			const { notifications } = await admin.client.notifications.find({
				workspaceId: WORKSPACE,
			});
			expect(
				notifications.find((notification) => notification.issueId === item),
			).toMatchObject({
				type: "status_changed",
				actorId: null,
				actorName: "forgejo-user",
			});
		} finally {
			await admin.client.githubRepo.updateStateRules({
				connectionId,
				openedStateId: null,
				mergedStateId: null,
			});
		}
	});

	test("Gitea's own headers work without Forgejo's", async () => {
		const item = await newItem();
		const response = await deliver(
			"create",
			{
				ref: `${item}-gitea`,
				ref_type: "branch",
				sha: "abc",
				repository,
				sender,
			},
			{ forge: "gitea" },
		);
		expect(response.status).toBe(200);
		expect((await refs(item)).map((ref) => ref.ref)).toEqual([`${item}-gitea`]);
	});

	test("refuses a wrong or missing signature", async () => {
		const item = await newItem();
		const create = { ref: `${item}-x`, ref_type: "branch", repository, sender };
		const wrong = await deliver("create", create, { key: "not the secret" });
		const missing = await deliver("create", create, {
			forge: "gitea",
			headers: { "x-gitea-signature": "" },
		});
		expect([wrong.status, missing.status]).toEqual([401, 401]);
		expect(await refs(item)).toEqual([]);
	});

	test("refuses a body over 1 MB", async () => {
		const response = await deliver("push", {
			ref: "refs/heads/main",
			padding: "x".repeat(1024 * 1024),
			repository,
		});
		expect(response.status).toBe(413);
	});

	test("ignores another repository and actions that change nothing shown", async () => {
		const item = await newItem();
		const other = await deliver("pull_request", {
			...pullRequest(item),
			repository: { ...repository, full_name: "home_lab/elsewhere" },
		});
		expect(await other.text()).toStartWith("Ignored");
		const labelled = await deliver(
			"pull_request",
			pullRequest(item, { action: "label_updated" }),
		);
		expect(await labelled.text()).toStartWith("Ignored");
		expect(await refs(item)).toEqual([]);
	});

	test("a connection only answers at its own forge's address", async () => {
		const github = await githubWebhookResponse(
			new Request(`http://localhost/api/github/webhook/${connectionId}`, {
				method: "POST",
				body: "{}",
			}),
			connectionId,
		);
		expect(github.status).toBe(404);

		await admin.client.project.create({
			id: "GTH",
			name: "Gitea GitHub",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const onGithub = await admin.client.githubRepo.connect({
			projectId: "GTH",
			repo: "octo-org/smelp-gitea",
		});
		const response = await deliver(
			"push",
			{ ref: "refs/heads/main", repository, sender },
			{ id: onGithub.id, key: onGithub.secret },
		);
		expect(response.status).toBe(404);
	});
});
