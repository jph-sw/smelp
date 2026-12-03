import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import fixture from "./fixtures/github-quokka.json";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { fetchGithubRepo, parseRepo } = await import("../src/lib/github-import");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "github_import_tests";
const REPO = "acme-labs/quokka";
const TOKEN = "github_pat_test_token";

function clientFor(token?: string) {
	const headers = new Headers(
		token ? { cookie: `auth_session=${token}` } : undefined,
	);
	return createRouterClient(router, {
		context: { headers, ip: "198.51.100.42" },
	});
}

async function createUser(
	email: string,
	fullName: string,
	displayName: string,
) {
	const { session, user } = await auth.signUp(
		email,
		fullName,
		displayName,
		"correct-horse-battery",
	);
	return { id: user.id, client: clientFor(session.authSessionToken) };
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

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

type Recorded = {
	status: number;
	headers?: Record<string, string>;
	body: unknown;
};
const RECORDED = fixture as Record<string, Recorded>;

// Answers GitHub requests from the recorded responses, and remembers each request.
function replay(responses: Record<string, Recorded> = RECORDED) {
	const requests: { url: string; headers: Headers }[] = [];
	const fake = async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		requests.push({ url, headers: new Headers(init?.headers) });
		const recorded = responses[url];
		if (!recorded) throw new Error(`No recorded response for ${url}`);
		return new Response(JSON.stringify(recorded.body), {
			status: recorded.status,
			headers: { "content-type": "application/json", ...recorded.headers },
		});
	};
	return { fake, requests };
}

let spy: ReturnType<typeof spyOn> | null = null;
function stubGithub(responses?: Record<string, Recorded>) {
	const { fake, requests } = replay(responses);
	spy = spyOn(globalThis, "fetch").mockImplementation(
		fake as unknown as typeof fetch,
	);
	return requests;
}
afterEach(() => {
	spy?.mockRestore();
	spy = null;
});

async function fetchRepo(user: User, input: { repo: string; token?: string }) {
	const stream = await user.client.githubImport.fetch({
		workspaceId: WORKSPACE,
		...input,
	});
	const events = [];
	for await (const event of stream) events.push(event);
	const done = events.at(-1);
	if (done?.type !== "done") throw new Error("The fetch didn't finish");
	return { events, snapshotId: done.snapshotId, dryRun: done.dryRun };
}

let admin: User;
let alice: User;
let bob: User;
let carol: User;
let plain: User;
let outsider: User;

beforeAll(async () => {
	admin = await createUser("gh-admin@example.test", "GitHub Admin", "ghadmin");
	// Matched by the email on alice's GitHub profile.
	alice = await createUser("alice-quokka@example.test", "Alice E.", "Alice");
	// Matched by the full name on bob's GitHub profile.
	bob = await createUser("bob@example.test", "Bobby Quokka", "Bob Q");
	// Matched by username: carol's profile has no name or email.
	carol = await createUser("carol@example.test", "Carol C.", "carol");
	plain = await createUser("gh-plain@example.test", "Plain", "ghplain");
	outsider = await createUser("gh-out@example.test", "Out", "ghout");

	await admin.client.workspace.create({ name: "GitHub import tests" });
	for (const user of [alice, bob, carol, plain]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await outsider.client.workspace.create({ name: "GitHub import elsewhere" });
});

describe("github import: reading the repository", () => {
	test("takes owner/name or a github.com address", () => {
		expect(parseRepo("acme-labs/quokka")).toBe(REPO);
		expect(parseRepo("https://github.com/acme-labs/quokka.git")).toBe(REPO);
		expect(parseRepo("github.com/acme-labs/quokka/")).toBe(REPO);
		expect(parseRepo("acme-labs")).toBeNull();
		expect(parseRepo("acme-labs/quokka/issues")).toBeNull();
		expect(parseRepo("../etc/passwd")).toBeNull();
		expect(parseRepo("acme/..")).toBeNull();
	});

	test("follows every page, leaves pull requests out and sends the token only to the API", async () => {
		const { fake, requests } = replay();
		const progress: number[] = [];
		const data = await fetchGithubRepo({
			repo: REPO,
			token: TOKEN,
			fetch: fake,
			onProgress: (p) => progress.push(p.issues),
		});
		expect(data.issues.map((issue) => issue.number)).toEqual([1, 3, 4, 5]);
		expect(data.issues[0]?.comments.map((c) => c.body)).toEqual([
			"I can reproduce this on main.",
		]);
		expect(progress).toContain(2);
		expect(progress.at(-1)).toBe(4);
		for (const request of requests) {
			expect(request.url.startsWith("https://api.github.com/")).toBe(true);
			expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
		}
	});

	test("without a token, people are matched by username only", async () => {
		const { fake, requests } = replay();
		const data = await fetchGithubRepo({ repo: REPO, fetch: fake });
		expect(requests.some((r) => r.url.includes("/users/"))).toBe(false);
		expect(requests.every((r) => !r.headers.has("authorization"))).toBe(true);
		expect(data.userEmails?.size).toBe(0);
		expect(data.warnings).toContain(
			"5 GitHub user(s) are matched to people by their username only.",
		);
	});

	test("refuses to follow a page link off the API", async () => {
		const first = `https://api.github.com/repos/${REPO}/issues?state=all&sort=created&direction=asc&per_page=100`;
		const { fake } = replay({
			...RECORDED,
			[first]: {
				...(RECORDED[first] as Recorded),
				headers: { link: '<https://evil.example/steal>; rel="next"' },
			},
		});
		await expect(
			fetchGithubRepo({ repo: REPO, token: TOKEN, fetch: fake }),
		).rejects.toThrow("outside its API");
	});

	test("sits out a short rate limit and gives up on a long one", async () => {
		const first = `https://api.github.com/repos/${REPO}/issues?state=all&sort=created&direction=asc&per_page=100`;
		const now = 1_800_000_000_000;
		let limited = 1;
		const { fake } = replay();
		const slept: number[] = [];
		const limitedFetch = async (url: string, init: RequestInit) => {
			if (url === first && limited-- > 0) {
				return new Response("{}", {
					status: 403,
					headers: {
						"x-ratelimit-remaining": "0",
						"x-ratelimit-reset": String(now / 1000 + 20),
					},
				});
			}
			return fake(url, init);
		};
		const data = await fetchGithubRepo({
			repo: REPO,
			token: TOKEN,
			fetch: limitedFetch,
			now: () => now,
			sleep: async (ms) => {
				slept.push(ms);
			},
		});
		expect(slept).toEqual([21_000]);
		expect(data.issues).toHaveLength(4);

		const longWait = async () =>
			new Response("{}", {
				status: 429,
				headers: { "retry-after": "3600" },
			});
		await expect(
			fetchGithubRepo({
				repo: REPO,
				fetch: longWait,
				sleep: async () => {},
			}),
		).rejects.toThrow("rate limit for requests without a token is used up");
	});

	test("says when the token is wrong or the repository is missing", async () => {
		const status = (code: number) => async () =>
			new Response("{}", { status: code });
		await expect(
			fetchGithubRepo({ repo: REPO, token: "bad", fetch: status(401) }),
		).rejects.toThrow("didn't accept the token");
		await expect(
			fetchGithubRepo({ repo: REPO, token: TOKEN, fetch: status(404) }),
		).rejects.toThrow("no repository acme-labs/quokka");
	});
});

describe("github import: through the API", () => {
	test("only workspace admins", async () => {
		const requests = stubGithub();
		for (const user of [plain, outsider]) {
			const stream = user.client.githubImport.fetch({
				workspaceId: WORKSPACE,
				repo: REPO,
				token: TOKEN,
			});
			await expect(
				(async () => {
					for await (const _ of await stream) {
					}
				})(),
			).rejects.toMatchObject({
				code: user === outsider ? "NOT_FOUND" : "FORBIDDEN",
			});
		}
		expect(requests).toHaveLength(0);
	});

	test("a bad token comes back as a readable error", async () => {
		stubGithub({
			[`https://api.github.com/repos/${REPO}`]: { status: 401, body: {} },
		});
		await expect(
			fetchRepo(admin, { repo: REPO, token: "nope" }),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: "GitHub didn't accept the token. Check it and try again.",
		});
	});

	test("importing the recorded repository creates matching items, comments and labels", async () => {
		stubGithub();
		const { events, snapshotId, dryRun } = await fetchRepo(admin, {
			repo: REPO,
			token: TOKEN,
		});

		// Progress came before the result.
		expect(events.filter((e) => e.type === "progress").length).toBeGreaterThan(
			0,
		);
		expect(dryRun.errors).toEqual([]);
		expect(dryRun.projects).toHaveLength(1);
		const project = dryRun.projects[0];
		expect(project).toMatchObject({
			sourceKey: REPO,
			sourceName: "quokka",
			id: "QUOKK",
			include: true,
			workItems: 4,
			comments: 3,
			labels: 2,
			modules: 1,
		});
		expect(
			Object.fromEntries(dryRun.statuses.map((s) => [s.name, s.target])),
		).toEqual({
			Open: "todo",
			Closed: "done",
			"Closed as not planned": "cancelled",
		});
		const matched = Object.fromEntries(
			dryRun.users.map((u) => [u.key, [u.userId, u.matchedBy]]),
		);
		expect(matched).toEqual({
			alice: [alice.id, "email"],
			bob: [bob.id, "name"],
			carol: [carol.id, "name"],
			dave: [null, null],
			zed: [null, null],
		});

		// The token isn't needed again: preview and apply work on what was read.
		spy?.mockRestore();
		const failing = stubGithub({});
		const preview = await admin.client.githubImport.preview({
			workspaceId: WORKSPACE,
			snapshotId,
			mapping: { projects: { [REPO]: { name: "Quokka" } } },
		});
		expect(preview.projects[0]?.name).toBe("Quokka");

		// A member who isn't an admin can't use it.
		await expectCode(
			alice.client.githubImport.preview({ workspaceId: WORKSPACE, snapshotId }),
			"FORBIDDEN",
		);

		const result = await admin.client.githubImport.apply({
			workspaceId: WORKSPACE,
			snapshotId,
			mapping: { projects: { [REPO]: { name: "Quokka" } } },
		});
		expect(failing).toHaveLength(0);
		expect(result.projects).toEqual([
			{ id: "QUOKK", name: "Quokka", workItems: 4 },
		]);

		const issues = (await sql`
			SELECT issue.*, state.name AS stateName, module.name AS moduleName,
				module.targetDate AS moduleDate
			FROM issue
			JOIN state ON state.id = issue.state
			LEFT JOIN module ON module.id = issue.moduleId
			WHERE issue.projectId = 'QUOKK'
			ORDER BY issue.rank
		`) as {
			id: string;
			title: string;
			description: string;
			assignee: string | null;
			createdBy: string | null;
			type: string;
			stateName: string;
			moduleName: string | null;
			moduleDate: string | null;
			createdAt: number;
		}[];
		expect(issues.map((i) => [i.id, i.title, i.stateName])).toEqual([
			["QUOKK-1", "Router drops the trailing slash", "Todo"],
			["QUOKK-3", "Document the routing table", "Done"],
			["QUOKK-4", "Rewrite it in a different language", "Cancelled"],
			["QUOKK-5", "Support HTTP/3", "Todo"],
		]);
		const [one, three, four, five] = issues;
		expect(one?.assignee).toBe(alice.id);
		expect(one?.createdBy).toBe(carol.id);
		expect(one?.type).toBe("bug");
		expect(one?.createdAt).toBe(Date.parse("2026-10-01T09:30:00Z"));
		expect(one?.moduleName).toBe("v1.0");
		expect(one?.moduleDate).toBe("2026-12-31");
		// #123 references stay as text.
		expect(one?.description).toContain("See #3 for the old behavior.");
		expect(one?.description).toContain(
			"Imported from GitHub: acme-labs/quokka#1",
		);
		expect(one?.description).toContain("Also assigned in GitHub: bob");
		expect(three?.createdBy).toBe(alice.id);
		expect(four?.type).toBe("bug");
		expect(four?.createdBy).toBeNull();
		expect(five?.type).toBe("story");
		expect(five?.assignee).toBeNull();
		expect(five?.description).toContain("GitHub assignee: dave");
		expect(five?.moduleName).toBe("v1.0");

		const links = (await sql`
			SELECT issueId, url, title FROM issue_link
			WHERE issueId LIKE 'QUOKK-%' ORDER BY issueId
		`) as { issueId: string; url: string; title: string }[];
		expect(links).toEqual([
			{
				issueId: "QUOKK-1",
				url: "https://github.com/acme-labs/quokka/issues/1",
				title: "GitHub acme-labs/quokka#1",
			},
			{
				issueId: "QUOKK-3",
				url: "https://github.com/acme-labs/quokka/issues/3",
				title: "GitHub acme-labs/quokka#3",
			},
			{
				issueId: "QUOKK-4",
				url: "https://github.com/acme-labs/quokka/issues/4",
				title: "GitHub acme-labs/quokka#4",
			},
			{
				issueId: "QUOKK-5",
				url: "https://github.com/acme-labs/quokka/issues/5",
				title: "GitHub acme-labs/quokka#5",
			},
		]);

		const comments = (await sql`
			SELECT issueId, authorId, body, createdAt FROM comment
			WHERE issueId LIKE 'QUOKK-%' ORDER BY createdAt
		`) as {
			issueId: string;
			authorId: string | null;
			body: string;
			createdAt: number;
		}[];
		expect(comments).toEqual([
			{
				issueId: "QUOKK-1",
				authorId: bob.id,
				body: "I can reproduce this on main.",
				createdAt: Date.parse("2026-10-02T11:00:00Z"),
			},
			{
				issueId: "QUOKK-3",
				authorId: alice.id,
				body: "Done in the wiki.",
				createdAt: Date.parse("2026-10-05T10:00:00Z"),
			},
			{
				issueId: "QUOKK-5",
				authorId: null,
				body: "Comment by zed in GitHub:\n\n+1, we need this.",
				createdAt: Date.parse("2026-10-08T07:00:00Z"),
			},
		]);

		const labels = (await sql`
			SELECT label.name, label.color, issue_label.issueId FROM label
			JOIN issue_label ON issue_label.labelId = label.id
			WHERE label.projectId = 'QUOKK' ORDER BY issue_label.issueId
		`) as { name: string; color: string; issueId: string }[];
		expect(labels).toEqual([
			{ name: "bug", color: "#d73a4a", issueId: "QUOKK-1" },
			{ name: "enhancement", color: "#a2eeef", issueId: "QUOKK-3" },
			{ name: "bug", color: "#d73a4a", issueId: "QUOKK-4" },
		]);

		const [counter] = (await sql`
			SELECT lastNumber FROM project_counter WHERE projectId = 'QUOKK'
		`) as { lastNumber: number }[];
		expect(counter?.lastNumber).toBe(5);

		const members = (await sql`
			SELECT userId, role FROM auth_space_member WHERE spaceId = 'QUOKK'
		`) as { userId: string; role: string }[];
		expect(new Set(members.map((m) => m.userId))).toEqual(
			new Set([admin.id, alice.id, bob.id, carol.id]),
		);

		const [record] = (await sql`
			SELECT source, sourceKey, itemCount FROM import_record
			WHERE projectId = 'QUOKK'
		`) as { source: string; sourceKey: string; itemCount: number }[];
		expect(record).toEqual({ source: "github", sourceKey: REPO, itemCount: 4 });

		// What was read is used once.
		await expectCode(
			admin.client.githubImport.apply({
				workspaceId: WORKSPACE,
				snapshotId,
				mapping: {},
			}),
			"NOT_FOUND",
		);
	});

	test("the same repository again is caught", async () => {
		stubGithub();
		const { dryRun } = await fetchRepo(admin, { repo: REPO, token: TOKEN });
		expect(dryRun.projects[0]).toMatchObject({
			alreadyImported: true,
			include: false,
		});
		expect(dryRun.errors).toContain("Select at least one project to import.");
	});
});
