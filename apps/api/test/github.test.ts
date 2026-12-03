import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { issueBranchName } from "../../web/lib/issue-branch";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");
const { githubWebhookResponse } = await import("../src/lib/github-webhook");
const { describe: describeNotification, notificationsIdle } = await import(
	"../src/lib/notifications"
);
const { closingKeys, issueKeys } = await import("../src/lib/github");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "github_tests";
const PROJECT = "GHB";
const OTHER_PROJECT = "GHO";
const REPO = "octo-org/smelp-test";
const REPO_URL = `https://github.com/${REPO}`;

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

const clientWith = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.12" } });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`gh-${name}-${userCount}@example.test`,
		name,
		`gh-${name}-${userCount}`,
		"correct-horse-battery",
	);
	return {
		id: user.id,
		client: clientWith(
			new Headers({ cookie: `auth_session=${session.authSessionToken}` }),
		),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

async function addMember(spaceId: string, userId: string, role: string) {
	const member = {
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	};
	await sql`INSERT INTO auth_space_member ${sql(member)}`;
}

let admin: User;
let member: User;
let instanceAdmin: User;
let stateId: string;
let connectionId: string;
let secret: string;
let issueId: string;
let otherIssueId: string;

// A project of its own with a repository connected, for tests that change or
// remove the connection.
async function connectedProject(projectId: string) {
	await admin.client.project.create({
		id: projectId,
		name: `GitHub ${projectId}`,
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	await addMember(projectId, member.id, "member");
	const state = (await admin.client.states.find({ projectId }))[0]?.id ?? "";
	const item = await admin.client.issue.create({
		title: "Linked from GitHub",
		description: "",
		state,
		workspaceId: WORKSPACE,
		projectId,
	});
	const connection = await admin.client.githubRepo.connect({
		projectId,
		repo: REPO,
	});
	return {
		itemId: item.id,
		connectionId: connection.id,
		secret: connection.secret,
	};
}

// A new item in the connected project, so each test sees only its own links.
async function newItem() {
	const item = await admin.client.issue.create({
		title: "Linked from GitHub",
		description: "",
		state: stateId,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});
	return item.id;
}

const repository = { full_name: REPO, html_url: REPO_URL, private: false };
const sender = { login: "octocat", id: 1 };

function sign(body: string, key = secret) {
	return `sha256=${createHmac("sha256", key).update(body).digest("hex")}`;
}

async function deliver(
	event: string,
	payload: unknown,
	{
		signature,
		id = connectionId,
		key = secret,
	}: { signature?: string | null; id?: string; key?: string } = {},
) {
	const body = JSON.stringify(payload);
	const headers = new Headers({
		"content-type": "application/json",
		"x-github-event": event,
		"x-github-delivery": crypto.randomUUID(),
	});
	const signed = signature === undefined ? sign(body, key) : signature;
	if (signed !== null) headers.set("x-hub-signature-256", signed);
	return githubWebhookResponse(
		new Request(`http://localhost/api/github/webhook/${id}`, {
			method: "POST",
			headers,
			body,
		}),
		id,
	);
}

const pullRequest = (
	overrides: Partial<{
		action: string;
		title: string;
		body: string | null;
		state: "open" | "closed";
		merged: boolean;
		number: number;
		key: string;
	}> = {},
) => {
	const { action = "opened", number = 3, merged = false } = overrides;
	return {
		action,
		number,
		pull_request: {
			number,
			title: overrides.title ?? "Fix the board",
			body:
				overrides.body === undefined
					? `Closes ${overrides.key ?? "GHB-1"}`
					: overrides.body,
			html_url: `${REPO_URL}/pull/${number}`,
			state: overrides.state ?? "open",
			merged,
			merged_at: merged ? "2026-11-17T10:00:00Z" : null,
			user: { login: "pr-author", id: 2 },
			head: { ref: "feature/board", sha: "abc" },
			base: { ref: "main" },
		},
		repository,
		sender,
	};
};

async function refs(id = issueId, client = member.client) {
	return client.githubRefs.find({ issueId: id });
}

async function githubActivity(id: string) {
	const activity = await member.client.activity.findForIssue({ issueId: id });
	return activity.filter((entry) => entry.action.includes("pull_request"));
}

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	instanceAdmin = await createUser("instance-admin");
	await sql`UPDATE auth_user SET role = 'admin' WHERE id = ${instanceAdmin.id}`;

	await admin.client.workspace.create({ name: "GitHub tests" });
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await admin.client.project.create({
			id,
			name: `GitHub ${id}`,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	await addMember(WORKSPACE, member.id, "member");
	await addMember(PROJECT, member.id, "member");

	stateId =
		(await admin.client.states.find({ projectId: PROJECT }))[0]?.id ?? "";
	const otherStateId =
		(await admin.client.states.find({ projectId: OTHER_PROJECT }))[0]?.id ?? "";
	const newIssue = (projectId: string, state: string) =>
		admin.client.issue.create({
			title: "Linked from GitHub",
			description: "",
			state,
			workspaceId: WORKSPACE,
			projectId,
		});
	issueId = (await newIssue(PROJECT, stateId)).id;
	otherIssueId = (await newIssue(OTHER_PROJECT, otherStateId)).id;

	const connection = await admin.client.githubRepo.connect({
		projectId: PROJECT,
		repo: ` https://github.com/${REPO}.git `,
	});
	connectionId = connection.id;
	secret = connection.secret;
});

describe("connecting a repository", () => {
	test("gives the webhook address and secret once, and reads never show the secret", async () => {
		expect(issueId).toBe(`${PROJECT}-1`);
		const found = await admin.client.githubRepo.list({ projectId: PROJECT });
		expect(found).toEqual([
			{
				id: connectionId,
				provider: "github",
				baseUrl: null,
				repo: REPO,
				webUrl: REPO_URL,
				webhookPath: `/api/github/webhook/${connectionId}`,
				createdAt: expect.any(Number),
				openedStateId: null,
				mergedStateId: null,
			},
		]);
		expect(JSON.stringify(found)).not.toContain(secret);
		expect(secret).toMatch(/^[0-9a-f]{64}$/);
	});

	test("only a project admin may connect, regenerate or disconnect", async () => {
		await expectCode(
			member.client.githubRepo.connect({
				projectId: OTHER_PROJECT,
				repo: REPO,
			}),
			"NOT_FOUND",
		);
		await expectCode(
			member.client.githubRepo.regenerateSecret({ connectionId }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.githubRepo.disconnect({ connectionId }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.githubRepo.list({ projectId: PROJECT }),
			"FORBIDDEN",
		);
	});

	test("refuses the same repository twice, in any case, and a malformed name", async () => {
		await expectCode(
			admin.client.githubRepo.connect({
				projectId: PROJECT,
				repo: REPO.toUpperCase(),
			}),
			"CONFLICT",
		);
		await expectCode(
			admin.client.githubRepo.connect({
				projectId: OTHER_PROJECT,
				repo: "not a repo",
			}),
			"BAD_REQUEST",
		);
	});
});

describe("webhook deliveries", () => {
	test("answers ping", async () => {
		const response = await deliver("ping", {
			zen: "Keep it simple.",
			hook_id: 1,
		});
		expect(response.status).toBe(200);
	});

	test("refuses a bad or missing signature", async () => {
		const item = await newItem();
		const create = {
			ref: `${item}-unsigned`,
			ref_type: "branch",
			repository,
			sender,
		};
		expect((await deliver("create", create, { signature: null })).status).toBe(
			401,
		);
		expect(
			(await deliver("create", create, { signature: sign("other body") }))
				.status,
		).toBe(401);
		expect(
			(await deliver("create", create, { signature: "sha256=zz" })).status,
		).toBe(401);
		expect(await refs(item)).toEqual([]);
	});

	test("unsigned deliveries don't use up the connection's rate limit", async () => {
		for (let i = 0; i < 310; i++) {
			const response = await deliver("ping", {}, { signature: null });
			expect(response.status).toBe(401);
		}
		expect((await deliver("ping", {})).status).toBe(200);
	});

	test("refuses a body over 1 MB before reading it", async () => {
		const response = await deliver("push", {
			ref: "refs/heads/main",
			padding: "x".repeat(1024 * 1024),
			repository,
		});
		expect(response.status).toBe(413);
	});

	test("links a new branch named after the item", async () => {
		const item = await newItem();
		const branch = `${item.toLowerCase()}-foo`;
		const response = await deliver("create", {
			ref: branch,
			ref_type: "branch",
			master_branch: "main",
			repository,
			sender,
		});
		expect(response.status).toBe(200);
		expect(await refs(item)).toEqual([
			expect.objectContaining({
				kind: "branch",
				repo: REPO,
				ref: branch,
				url: `${REPO_URL}/tree/${branch}`,
				state: null,
				author: "octocat",
			}),
		]);
	});

	test("links each commit of a push and the pushed branch", async () => {
		const item = await newItem();
		const sha = "a".repeat(40);
		const response = await deliver("push", {
			ref: `refs/heads/${item}-foo`,
			before: "0".repeat(40),
			after: sha,
			deleted: false,
			repository,
			sender,
			pusher: { name: "octocat", email: "octocat@example.test" },
			commits: [
				{
					id: sha,
					message: `${item} fix\n\nLonger explanation.`,
					url: `${REPO_URL}/commit/${sha}`,
					author: {
						name: "Octo Cat",
						email: "octocat@example.test",
						username: "octocat",
					},
				},
				{
					id: "b".repeat(40),
					message: "Unrelated tidy-up",
					url: `${REPO_URL}/commit/${"b".repeat(40)}`,
					author: { name: "Octo Cat", email: "octocat@example.test" },
				},
			],
		});
		expect(response.status).toBe(200);
		const linked = await refs(item);
		expect(linked.map(({ kind, ref }) => [kind, ref])).toEqual([
			["branch", `${item}-foo`],
			["commit", sha],
		]);
		expect(linked.find((ref) => ref.kind === "commit")).toMatchObject({
			title: `${item} fix`,
			author: "octocat",
			url: `${REPO_URL}/commit/${sha}`,
		});
	});

	test("links a pull request once however often it is delivered or edited", async () => {
		const item = await newItem();
		const opened = pullRequest({ key: item });
		expect((await deliver("pull_request", opened)).status).toBe(200);
		await deliver("pull_request", opened);
		await deliver(
			"pull_request",
			pullRequest({
				key: item,
				action: "edited",
				title: "Fix the board for good",
			}),
		);

		const pulls = (await refs(item)).filter(
			(ref) => ref.kind === "pull_request",
		);
		expect(pulls).toEqual([
			expect.objectContaining({
				ref: "3",
				title: "Fix the board for good",
				url: `${REPO_URL}/pull/3`,
				state: "open",
				author: "pr-author",
			}),
		]);

		await eventBus.drain();
		const activity = await githubActivity(item);
		expect(activity).toEqual([
			expect.objectContaining({
				action: "issue.pull_request_linked",
				newValue: "3",
				actorName: "octocat",
			}),
		]);
	});

	test("an edit that drops a key unlinks the pull request from that item only", async () => {
		const dropped = await newItem();
		const kept = await newItem();
		await deliver(
			"pull_request",
			pullRequest({ number: 6, body: `Closes ${dropped} and ${kept}` }),
		);
		await deliver("push", {
			ref: "refs/heads/main",
			repository,
			sender,
			commits: [
				{
					id: "c0ffee6",
					message: `${dropped} first try`,
					url: `${REPO_URL}/commit/c0ffee6`,
				},
			],
		});

		const edited = pullRequest({
			number: 6,
			action: "edited",
			body: `Closes ${kept}`,
		});
		expect((await deliver("pull_request", edited)).status).toBe(200);
		await deliver("pull_request", edited);

		expect((await refs(dropped)).map(({ kind, ref }) => [kind, ref])).toEqual([
			["commit", "c0ffee6"],
		]);
		expect((await refs(kept)).map(({ kind, ref }) => [kind, ref])).toEqual([
			["pull_request", "6"],
		]);

		await eventBus.drain();
		const activity = await githubActivity(dropped);
		expect(activity.map(({ action }) => action)).toEqual([
			"issue.pull_request_linked",
			"issue.pull_request_unlinked",
		]);
		expect(activity[1]).toMatchObject({ oldValue: "6", actorName: "octocat" });
		expect((await githubActivity(kept)).map(({ action }) => action)).toEqual([
			"issue.pull_request_linked",
		]);
	});

	test("marks a merged pull request and logs the merge once", async () => {
		const item = await newItem();
		await deliver("pull_request", pullRequest({ key: item, number: 5 }));
		const merged = pullRequest({
			key: item,
			number: 5,
			action: "closed",
			state: "closed",
			merged: true,
		});
		expect((await deliver("pull_request", merged)).status).toBe(200);
		await deliver("pull_request", merged);

		const pulls = (await refs(item)).filter(
			(ref) => ref.kind === "pull_request",
		);
		expect(pulls).toEqual([
			expect.objectContaining({ ref: "5", state: "merged" }),
		]);

		await eventBus.drain();
		const actions = (await githubActivity(item)).map((e) => e.action);
		expect(actions).toEqual([
			"issue.pull_request_linked",
			"issue.pull_request_merged",
		]);
	});

	test("a pull request closed without merging is closed", async () => {
		const item = await newItem();
		await deliver(
			"pull_request",
			pullRequest({ number: 4, body: item, action: "opened" }),
		);
		await deliver(
			"pull_request",
			pullRequest({
				number: 4,
				body: item,
				action: "closed",
				state: "closed",
			}),
		);
		const pull = (await refs(item)).find(
			(ref) => ref.kind === "pull_request" && ref.ref === "4",
		);
		expect(pull?.state).toBe("closed");
	});

	test("ignores another repository, other projects' keys and items that don't exist", async () => {
		const item = await newItem();
		const response = await deliver("create", {
			ref: `${item}-elsewhere`,
			ref_type: "branch",
			repository: {
				full_name: "someone/else",
				html_url: "https://github.com/someone/else",
			},
			sender,
		});
		expect(response.status).toBe(200);
		expect(await refs(item)).toEqual([]);

		await deliver(
			"pull_request",
			pullRequest({
				number: 9,
				title: `${otherIssueId} and GHB-999999 and X${item} and ${item}a`,
				body: null,
			}),
		);
		expect(await refs(item)).toEqual([]);
		expect(await refs(otherIssueId, admin.client)).toEqual([]);
	});

	test("links a pull request that names 70,000 keys", async () => {
		const item = await newItem();
		const keys = Array.from({ length: 70_000 }, (_, i) => `GHB-${i + 1}`);
		const response = await deliver(
			"pull_request",
			pullRequest({ number: 40, title: "Many keys", body: keys.join(" ") }),
		);
		expect(response.status).toBe(200);
		expect(
			(await refs(item)).some(
				(ref) => ref.kind === "pull_request" && ref.ref === "40",
			),
		).toBe(true);
	});

	test("an archived project links nothing until it is unarchived", async () => {
		const item = await newItem();
		const branch = {
			ref: `${item}-archived`,
			ref_type: "branch",
			repository,
			sender,
		};
		await admin.client.project.archive({ projectId: PROJECT });
		try {
			expect((await deliver("create", branch)).status).toBe(200);
			expect(await refs(item)).toEqual([]);
		} finally {
			await admin.client.project.unarchive({ projectId: PROJECT });
		}
		await deliver("create", branch);
		expect((await refs(item)).map((ref) => ref.ref)).toContain(
			`${item}-archived`,
		);
	});

	test("an unknown connection is not found", async () => {
		const response = await deliver("ping", {}, { id: crypto.randomUUID() });
		expect(response.status).toBe(404);
	});
});

describe("item keys in text", () => {
	test("match whole keys in any case, and nothing longer", () => {
		expect(issueKeys("smelp-1-foo", "SMELP")).toEqual(["SMELP-1"]);
		expect(issueKeys("SMELP-1 fix", "SMELP")).toEqual(["SMELP-1"]);
		expect(issueKeys("feat/SMELP-2_and SMELP-2", "SMELP")).toEqual(["SMELP-2"]);
		expect(issueKeys("XSMELP-1 SMELP-10 SMELP-1a", "SMELP")).toEqual([
			"SMELP-10",
		]);
	});

	test("find the item's key in its generated branch name", () => {
		for (const title of [
			"Copy item key",
			"2fa login",
			"🚀",
			"Follow up on SMELP-3",
			"Smelp 3 rollout",
			"smelp smelp 3 4",
			`${"a".repeat(42)} smelp-3a`,
		]) {
			const branch = issueBranchName("SMELP-12", title);
			expect(issueKeys(branch, "SMELP")).toEqual(["SMELP-12"]);
		}
		expect(issueKeys(issueBranchName("SMELP-12", "x"), "SMELP")).not.toContain(
			"SMELP-1",
		);
	});
});

describe("closing keywords", () => {
	test("name the items a pull request closes, and nothing it only mentions", () => {
		expect(
			closingKeys(
				"Fixes [GHB-1](https://x/GHB-1).\ncloses: ghb-2, resolved GHB-3\nPart of GHB-4, see GHB-5, prefixes GHB-6",
				"GHB",
			),
		).toEqual(["GHB-1", "GHB-2", "GHB-3"]);
		expect(closingKeys("Fixes GHB-10x and fix GHB-11", "GHB")).toEqual([
			"GHB-11",
		]);
	});
});

describe("state rules", () => {
	type Project = Awaited<ReturnType<typeof connectedProject>>;
	const states = async (projectId: string) =>
		Object.fromEntries(
			(await admin.client.states.find({ projectId })).map((state) => [
				state.name,
				state.id,
			]),
		);
	const stateOf = async (id: string) =>
		(await admin.client.issue.find({ issueId: id })).state;
	const send = (project: Project, payload: unknown) =>
		deliver("pull_request", payload, {
			id: project.connectionId,
			key: project.secret,
		});

	test("are off by default, so an opened and merged pull request moves nothing", async () => {
		const project = await connectedProject("GHN");
		const before = await stateOf(project.itemId);
		const body = `Fixes ${project.itemId}`;
		await send(project, pullRequest({ number: 1, body }));
		await send(
			project,
			pullRequest({
				number: 1,
				body,
				action: "closed",
				state: "closed",
				merged: true,
			}),
		);
		expect(await stateOf(project.itemId)).toBe(before);
	});

	test("move the item when its pull request opens and when it merges, logged under the GitHub user", async () => {
		const project = await connectedProject("GHS");
		const { "In Progress": started, Done: done } = await states("GHS");
		expect(started).toBeString();
		expect(done).toBeString();
		const rules = await admin.client.githubRepo.updateStateRules({
			connectionId: project.connectionId,
			openedStateId: started ?? null,
			mergedStateId: done ?? null,
		});
		expect(rules).toMatchObject({
			openedStateId: started,
			mergedStateId: done,
		});
		await member.client.issue.setWatching({
			issueId: project.itemId,
			watching: true,
		});

		const body = `Fixes [${project.itemId}](https://example.test)`;
		await send(project, pullRequest({ number: 1, body }));
		expect(await stateOf(project.itemId)).toBe(started ?? "");
		await send(
			project,
			pullRequest({
				number: 1,
				body,
				action: "closed",
				state: "closed",
				merged: true,
			}),
		);
		expect(await stateOf(project.itemId)).toBe(done ?? "");

		await eventBus.drain();
		const moves = (
			await member.client.activity.findForIssue({ issueId: project.itemId })
		).filter((entry) => entry.action === "status_changed");
		expect(moves).toEqual([
			expect.objectContaining({ newValue: started, actorName: "octocat" }),
			expect.objectContaining({ newValue: done, actorName: "octocat" }),
		]);
		await notificationsIdle();
		const inbox = await member.client.notifications.find({
			workspaceId: WORKSPACE,
		});
		const moved = inbox.notifications.find(
			(notification) => notification.issueId === project.itemId,
		);
		expect(moved).toMatchObject({
			type: "status_changed",
			actorId: null,
			actorName: "octocat",
		});
		expect(
			moved &&
				describeNotification(moved.type, moved.actorName ?? "", moved.title),
		).toStartWith("octocat changed the state of ");
	});

	test("a merge moves only items a closing keyword names, and never moves an item back", async () => {
		const project = await connectedProject("GHT");
		const { "In Progress": started, Done: done } = await states("GHT");
		await admin.client.githubRepo.updateStateRules({
			connectionId: project.connectionId,
			openedStateId: started ?? null,
			mergedStateId: done ?? null,
		});
		const mentioned = project.itemId;
		const finished = (
			await admin.client.issue.create({
				title: "Already done",
				description: "",
				state: done ?? "",
				workspaceId: WORKSPACE,
				projectId: "GHT",
			})
		).id;

		const body = `Part of ${mentioned}, follows ${finished}`;
		await send(project, pullRequest({ number: 2, body }));
		expect(await stateOf(mentioned)).toBe(started ?? "");
		expect(await stateOf(finished)).toBe(done ?? "");

		await send(
			project,
			pullRequest({
				number: 2,
				body,
				action: "closed",
				state: "closed",
				merged: true,
			}),
		);
		expect(await stateOf(mentioned)).toBe(started ?? "");
	});

	test("only take the project's own states, and only from a project admin", async () => {
		const otherState = (
			await admin.client.states.find({ projectId: PROJECT })
		)[0]?.id;
		await expectCode(
			admin.client.githubRepo.updateStateRules({
				connectionId: crypto.randomUUID(),
				openedStateId: null,
				mergedStateId: null,
			}),
			"NOT_FOUND",
		);
		const project = await connectedProject("GHU");
		await expectCode(
			admin.client.githubRepo.updateStateRules({
				connectionId: project.connectionId,
				openedStateId: otherState ?? null,
				mergedStateId: null,
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			member.client.githubRepo.updateStateRules({
				connectionId: project.connectionId,
				openedStateId: null,
				mergedStateId: null,
			}),
			"FORBIDDEN",
		);
	});
});

describe("several repositories on one project", () => {
	const push = (repo: string, sha: string, message: string) => ({
		ref: "refs/heads/main",
		before: "0".repeat(40),
		after: sha,
		deleted: false,
		repository: { full_name: repo, html_url: `https://github.com/${repo}` },
		sender,
		commits: [
			{
				id: sha,
				message,
				url: `https://github.com/${repo}/commit/${sha}`,
				author: { name: "Octo Cat", username: "octocat" },
			},
		],
	});

	test("each delivers signed pushes with its own secret, and both commits show on the item", async () => {
		const backend = await connectedProject("GHM");
		const frontend = await admin.client.githubRepo.connect({
			projectId: "GHM",
			repo: "octo-org/smelp-web",
		});
		expect(frontend.id).not.toBe(backend.connectionId);
		expect(frontend.secret).not.toBe(backend.secret);
		expect(
			(await admin.client.githubRepo.list({ projectId: "GHM" })).map(
				(connection) => connection.repo,
			),
		).toEqual([REPO, "octo-org/smelp-web"]);

		const item = backend.itemId;
		const apiSha = "c".repeat(40);
		const webSha = "d".repeat(40);
		const fromWeb = push("octo-org/smelp-web", webSha, `${item} web side`);

		// A secret only signs for its own repository's webhook.
		const swapped = await deliver("push", fromWeb, {
			id: frontend.id,
			key: backend.secret,
		});
		expect(swapped.status).toBe(401);

		const api = await deliver("push", push(REPO, apiSha, `${item} api side`), {
			id: backend.connectionId,
			key: backend.secret,
		});
		const web = await deliver("push", fromWeb, {
			id: frontend.id,
			key: frontend.secret,
		});
		expect([api.status, web.status]).toEqual([200, 200]);

		const commits = (await refs(item))
			.filter((ref) => ref.kind === "commit")
			.map(({ repo, ref }) => [repo, ref]);
		expect(commits).toContainEqual([REPO, apiSha]);
		expect(commits).toContainEqual(["octo-org/smelp-web", webSha]);

		// One repository's webhook doesn't take the other's events.
		const crossed = await deliver(
			"push",
			push(REPO, "e".repeat(40), `${item} crossed`),
			{ id: frontend.id, key: frontend.secret },
		);
		expect(await crossed.text()).toStartWith("Ignored");
	});

	test("disconnecting one leaves the other delivering", async () => {
		const first = await connectedProject("GHK");
		const second = await admin.client.githubRepo.connect({
			projectId: "GHK",
			repo: "octo-org/smelp-docs",
		});
		await admin.client.githubRepo.disconnect({
			connectionId: first.connectionId,
		});
		expect(
			(await admin.client.githubRepo.list({ projectId: "GHK" })).map(
				(connection) => connection.id,
			),
		).toEqual([second.id]);
		const id = second.id;
		const key = second.secret;
		expect((await deliver("ping", {}, { id, key })).status).toBe(200);
		expect(
			(await deliver("ping", {}, { id: first.connectionId, key: first.secret }))
				.status,
		).toBe(404);
	});
});

describe("regenerating and disconnecting", () => {
	test("a regenerated secret replaces the old one", async () => {
		const { connectionId: id, secret: old } = await connectedProject("GHR");
		const regenerated = await admin.client.githubRepo.regenerateSecret({
			connectionId: id,
		});
		expect(regenerated.secret).not.toBe(old);
		expect((await deliver("ping", {}, { id, key: old })).status).toBe(401);
		expect(
			(await deliver("ping", {}, { id, key: regenerated.secret })).status,
		).toBe(200);
	});
});

describe("on a public project", () => {
	const visitor = clientWith(new Headers());

	afterAll(async () => {
		// Other test files share this database and expect a closed instance.
		await admin.client.workspace.update({
			workspaceId: WORKSPACE,
			public: false,
		});
		await instanceAdmin.client.instance.update({ publicAccess: false });
	});

	test("anyone who can read the item sees its development list", async () => {
		const {
			itemId,
			connectionId: id,
			secret: key,
		} = await connectedProject("GHP");
		await deliver("pull_request", pullRequest({ key: itemId }), { id, key });
		await expectCode(refs(itemId, visitor), "UNAUTHORIZED");

		await instanceAdmin.client.instance.update({ publicAccess: true });
		await admin.client.workspace.update({
			workspaceId: WORKSPACE,
			public: true,
		});
		await admin.client.project.update({ projectId: "GHP", access: "public" });

		const linked = await refs(itemId, visitor);
		expect(linked.map((ref) => ref.kind)).toContain("pull_request");
		await expectCode(
			visitor.githubRepo.list({ projectId: "GHP" }),
			"UNAUTHORIZED",
		);
	});

	test("disconnecting stops deliveries and keeps what was linked", async () => {
		const {
			itemId,
			connectionId: id,
			secret: key,
		} = await connectedProject("GHD");
		await deliver("pull_request", pullRequest({ key: itemId }), { id, key });
		await admin.client.githubRepo.disconnect({ connectionId: id });
		expect(await admin.client.githubRepo.list({ projectId: "GHD" })).toEqual(
			[],
		);
		expect((await deliver("ping", {}, { id, key })).status).toBe(404);
		expect((await refs(itemId)).length).toBeGreaterThan(0);
	});
});
