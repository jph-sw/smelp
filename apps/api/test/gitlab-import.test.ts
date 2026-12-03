import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import fixture from "./fixtures/gitlab-wombat.json";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { fetchGitlabProject, parseBaseUrl, parseProjectPath } = await import(
	"../src/lib/gitlab-import"
);

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "gitlab_import_tests";
const BASE = "https://gitlab.example.com";
const PROJECT = "acme/tools/wombat";
const TOKEN = "glpat-test-token";
const API = `${BASE}/api/v4`;

function clientFor(token?: string) {
	const headers = new Headers(
		token ? { cookie: `auth_session=${token}` } : undefined,
	);
	return createRouterClient(router, {
		context: { headers, ip: "198.51.100.43" },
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

// Answers GitLab requests from the recorded responses, and remembers each request.
function replay(responses: Record<string, Recorded> = RECORDED) {
	const requests: { url: string; headers: Headers; redirect?: string }[] = [];
	const fake = async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		requests.push({
			url,
			headers: new Headers(init?.headers),
			redirect: init?.redirect,
		});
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
function stubGitlab(responses?: Record<string, Recorded>) {
	const { fake, requests } = replay(responses);
	spy = spyOn(globalThis, "fetch").mockImplementation(
		fake as unknown as typeof fetch,
	);
	return requests;
}
const allowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES;
afterEach(() => {
	spy?.mockRestore();
	spy = null;
	if (allowPrivate === undefined) {
		delete process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES;
	} else {
		process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = allowPrivate;
	}
});

async function fetchProject(
	user: User,
	input: { baseUrl?: string; project: string; token?: string },
) {
	const stream = await user.client.gitlabImport.fetch({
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
let wanda: User;
let otto: User;
let pia: User;
let plain: User;
let outsider: User;

beforeAll(async () => {
	admin = await createUser(
		"glimp-admin@example.test",
		"GitLab Admin",
		"glimpadmin",
	);
	// Matched by the full name GitLab gives.
	wanda = await createUser(
		"wanda-glimp@example.test",
		"Wanda Wombat",
		"Wanda W",
	);
	// Matched by username.
	otto = await createUser("otto-glimp@example.test", "Otto Wombat", "otto");
	pia = await createUser("pia-glimp@example.test", "Pia Wombat", "pia");
	plain = await createUser("glimp-plain@example.test", "Plain", "glimpplain");
	outsider = await createUser("glimp-out@example.test", "Out", "glimpout");

	await admin.client.workspace.create({ name: "GitLab import tests" });
	for (const user of [wanda, otto, pia, plain]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await outsider.client.workspace.create({ name: "GitLab import elsewhere" });
});

describe("gitlab import: reading the project", () => {
	test("takes gitlab.com or a self-managed address, and a path or the project's address", () => {
		expect(parseBaseUrl(undefined)).toBe("https://gitlab.com");
		expect(parseBaseUrl("gitlab.example.com/")).toBe(BASE);
		expect(parseBaseUrl("https://example.com/gitlab/api/v4")).toBe(
			"https://example.com/gitlab",
		);
		expect(parseBaseUrl("ftp://gitlab.example.com")).toBeNull();
		expect(parseBaseUrl("https://user:pw@gitlab.example.com")).toBeNull();

		expect(parseProjectPath(PROJECT, BASE)).toBe(PROJECT);
		expect(
			parseProjectPath(`${BASE}/acme/tools/wombat/-/issues?state=all`, BASE),
		).toBe(PROJECT);
		expect(parseProjectPath(`${BASE}/acme/tools/wombat.git`, BASE)).toBe(
			PROJECT,
		);
		expect(
			parseProjectPath(
				"https://example.com/gitlab/acme/wombat",
				"https://example.com/gitlab",
			),
		).toBe("acme/wombat");
		expect(parseProjectPath("https://elsewhere.test/acme/wombat", BASE)).toBe(
			null,
		);
		expect(parseProjectPath("wombat", BASE)).toBeNull();
		expect(parseProjectPath("../etc/passwd", BASE)).toBeNull();
		expect(parseProjectPath("acme/..", BASE)).toBeNull();
	});

	test("follows every page, keeps system notes out and sends the token only to the instance", async () => {
		const { fake, requests } = replay();
		const progress: number[] = [];
		const data = await fetchGitlabProject({
			baseUrl: BASE,
			project: PROJECT,
			token: TOKEN,
			fetch: fake,
			onProgress: (p) => progress.push(p.issues),
		});
		expect(data.issues.map((issue) => issue.number)).toEqual([1, 2, 4]);
		expect(data.issues[0]?.comments.map((c) => c.body)).toEqual([
			"Reproduced on 2.0-rc1.",
			"Same here.",
		]);
		expect(data.issues[2]?.comments.map((c) => c.body)).toEqual([
			"Looking into it.",
		]);
		// Issue 2 has no notes, so they aren't asked for.
		expect(requests.some((r) => r.url.includes("/issues/2/notes"))).toBe(false);
		expect(progress).toContain(2);
		expect(progress.at(-1)).toBe(3);
		expect(Object.fromEntries(data.iterationDates)).toEqual({
			"2026-11-02 – 2026-11-15": {
				startDate: "2026-11-02",
				endDate: "2026-11-15",
			},
			"Sprint 7": { startDate: "2026-11-16", endDate: "2026-11-29" },
		});
		for (const request of requests) {
			expect(request.url.startsWith(`${API}/`)).toBe(true);
			expect(request.headers.get("private-token")).toBe(TOKEN);
			expect(request.redirect).toBe("manual");
		}
	});

	test("builds page addresses itself instead of following GitLab's links", async () => {
		const first = `${API}/projects/4242/issues?scope=all&state=all&order_by=created_at&sort=asc&with_labels_details=true&per_page=100&page=1`;
		const { fake, requests } = replay({
			...RECORDED,
			[first]: {
				...(RECORDED[first] as Recorded),
				headers: {
					link: '<https://evil.example/steal?page=2>; rel="next"',
				},
			},
		});
		const data = await fetchGitlabProject({
			baseUrl: BASE,
			project: PROJECT,
			token: TOKEN,
			fetch: fake,
		});
		expect(data.issues).toHaveLength(3);
		expect(requests.every((r) => r.url.startsWith(`${API}/`))).toBe(true);
	});

	test("sits out a short rate limit and gives up on a long one", async () => {
		const first = `${API}/projects/4242/issues?scope=all&state=all&order_by=created_at&sort=asc&with_labels_details=true&per_page=100&page=1`;
		let limited = 1;
		const { fake } = replay();
		const slept: number[] = [];
		const limitedFetch = async (url: string, init: RequestInit) => {
			if (url === first && limited-- > 0) {
				return new Response("{}", {
					status: 429,
					headers: { "retry-after": "20" },
				});
			}
			return fake(url, init);
		};
		const data = await fetchGitlabProject({
			baseUrl: BASE,
			project: PROJECT,
			fetch: limitedFetch,
			sleep: async (ms) => {
				slept.push(ms);
			},
		});
		expect(slept).toEqual([20_000]);
		expect(data.issues).toHaveLength(3);

		const longWait = async () =>
			new Response("{}", { status: 429, headers: { "retry-after": "3600" } });
		await expect(
			fetchGitlabProject({
				baseUrl: BASE,
				project: PROJECT,
				fetch: longWait,
				sleep: async () => {},
			}),
		).rejects.toThrow("rate limit for requests without a token is used up");
	});

	test("says when the token is wrong, the project is missing or it redirects", async () => {
		const status = (code: number) => async () =>
			new Response("{}", { status: code });
		const read = (code: number) =>
			fetchGitlabProject({
				baseUrl: BASE,
				project: PROJECT,
				token: TOKEN,
				fetch: status(code),
			});
		await expect(read(401)).rejects.toThrow("didn't accept the token");
		await expect(read(404)).rejects.toThrow("no project acme/tools/wombat");
		await expect(read(302)).rejects.toThrow("redirected the request");
	});
});

describe("gitlab import: through the API", () => {
	test("only workspace admins", async () => {
		process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
		const requests = stubGitlab();
		for (const user of [plain, outsider]) {
			const stream = user.client.gitlabImport.fetch({
				workspaceId: WORKSPACE,
				baseUrl: BASE,
				project: PROJECT,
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

	test("an instance on a private network is refused unless the admin allows it", async () => {
		process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "false";
		const requests = stubGitlab();
		await expect(
			fetchProject(admin, {
				baseUrl: "http://127.0.0.1:8080",
				project: PROJECT,
			}),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message:
				"This address is on a private network, which this instance doesn't allow.",
		});
		expect(requests).toHaveLength(0);
	});

	test("importing the recorded project creates matching items, comments, labels and estimates", async () => {
		process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
		stubGitlab();
		const { events, snapshotId, dryRun } = await fetchProject(admin, {
			baseUrl: BASE,
			project: `${BASE}/acme/tools/wombat`,
			token: TOKEN,
		});

		expect(events.filter((e) => e.type === "progress").length).toBeGreaterThan(
			0,
		);
		expect(dryRun.errors).toEqual([]);
		expect(dryRun.projects).toHaveLength(1);
		expect(dryRun.projects[0]).toMatchObject({
			sourceKey: PROJECT,
			sourceName: "Wombat",
			id: "WOMBA",
			include: true,
			workItems: 3,
			comments: 3,
			labels: 3,
			modules: 1,
			cycles: 2,
		});
		expect(
			Object.fromEntries(dryRun.statuses.map((s) => [s.name, s.target])),
		).toEqual({ Open: "todo", Closed: "done" });
		// Iterations come with their days, so they're switched on.
		expect(dryRun.sprints).toEqual([
			expect.objectContaining({
				name: "2026-11-02 – 2026-11-15",
				startDate: "2026-11-02",
				endDate: "2026-11-15",
			}),
			expect.objectContaining({
				name: "Sprint 7",
				startDate: "2026-11-16",
				endDate: "2026-11-29",
			}),
		]);
		expect(dryRun.warnings).toContain(
			"1 work item(s) are confidential in GitLab. Everyone who can see the smelp project can read them.",
		);
		const matched = Object.fromEntries(
			dryRun.users.map((u) => [u.key, u.userId]),
		);
		expect(matched).toEqual({
			wanda: wanda.id,
			otto: otto.id,
			pia: pia.id,
			dave_gl: null,
			zed: null,
		});

		// The token isn't needed again: preview and apply work on what was read.
		spy?.mockRestore();
		const failing = stubGitlab({});
		const mapping = {
			projects: { [PROJECT]: { name: "Wombat" } },
			sprints: Object.fromEntries(
				dryRun.sprints.map((s) => [
					s.name,
					{ startDate: s.startDate ?? "", endDate: s.endDate ?? "" },
				]),
			),
		};
		await expectCode(
			wanda.client.gitlabImport.preview({ workspaceId: WORKSPACE, snapshotId }),
			"FORBIDDEN",
		);
		const result = await admin.client.gitlabImport.apply({
			workspaceId: WORKSPACE,
			snapshotId,
			mapping,
		});
		expect(failing).toHaveLength(0);
		expect(result.projects).toEqual([
			{ id: "WOMBA", name: "Wombat", workItems: 3 },
		]);

		const issues = (await sql`
			SELECT issue.*, state.name AS stateName, module.name AS moduleName,
				module.targetDate AS moduleDate, cycle.name AS cycleName
			FROM issue
			JOIN state ON state.id = issue.state
			LEFT JOIN module ON module.id = issue.moduleId
			LEFT JOIN cycle ON cycle.id = issue.cycleId
			WHERE issue.projectId = 'WOMBA'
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
			cycleName: string | null;
			estimate: number | null;
			dueDate: string | null;
			createdAt: number;
		}[];
		expect(issues.map((i) => [i.id, i.title, i.stateName])).toEqual([
			["WOMBA-1", "Burrow collapses under load", "Todo"],
			["WOMBA-2", "Write a burrowing guide", "Done"],
			["WOMBA-4", "Night-time outage", "Todo"],
		]);
		const [one, two, four] = issues;
		expect(one).toMatchObject({
			assignee: wanda.id,
			createdBy: pia.id,
			type: "bug",
			estimate: 3,
			dueDate: "2026-11-20",
			moduleName: "v2.0",
			moduleDate: "2026-12-31",
			cycleName: "2026-11-02 – 2026-11-15",
			createdAt: Date.parse("2026-10-01T09:30:00Z"),
		});
		expect(one?.description).toContain("Related to #2, cc @otto.");
		expect(one?.description).toContain(
			"Imported from GitLab: acme/tools/wombat#1",
		);
		expect(one?.description).toContain("Also assigned in GitLab: otto");
		expect(two).toMatchObject({
			type: "task",
			estimate: 1,
			createdBy: wanda.id,
			cycleName: "Sprint 7",
			moduleName: null,
		});
		expect(four).toMatchObject({
			type: "bug",
			estimate: null,
			assignee: null,
			createdBy: null,
		});
		expect(four?.description).toContain("GitLab type: incident");
		expect(four?.description).toContain("GitLab weight: 2000");
		expect(four?.description).toContain("Confidential in GitLab");

		const links = (await sql`
			SELECT issueId, url FROM issue_link
			WHERE issueId LIKE 'WOMBA-%' ORDER BY issueId
		`) as { issueId: string; url: string }[];
		expect(links).toEqual([
			{
				issueId: "WOMBA-1",
				url: "https://gitlab.example.com/acme/tools/wombat/-/issues/1",
			},
			{
				issueId: "WOMBA-2",
				url: "https://gitlab.example.com/acme/tools/wombat/-/issues/2",
			},
			{
				issueId: "WOMBA-4",
				url: "https://gitlab.example.com/acme/tools/wombat/-/issues/4",
			},
		]);

		const comments = (await sql`
			SELECT issueId, authorId, body, createdAt FROM comment
			WHERE issueId LIKE 'WOMBA-%' ORDER BY createdAt
		`) as {
			issueId: string;
			authorId: string | null;
			body: string;
			createdAt: number;
		}[];
		expect(comments).toEqual([
			{
				issueId: "WOMBA-1",
				authorId: otto.id,
				body: "Reproduced on 2.0-rc1.",
				createdAt: Date.parse("2026-10-02T11:00:00Z"),
			},
			{
				issueId: "WOMBA-1",
				authorId: null,
				body: "Comment by zed in GitLab:\n\nSame here.",
				createdAt: Date.parse("2026-10-03T12:00:00Z"),
			},
			{
				issueId: "WOMBA-4",
				authorId: wanda.id,
				body: "Looking into it.",
				createdAt: Date.parse("2026-10-05T07:00:00Z"),
			},
		]);

		const labels = (await sql`
			SELECT label.name, label.color, issue_label.issueId FROM label
			JOIN issue_label ON issue_label.labelId = label.id
			WHERE label.projectId = 'WOMBA' ORDER BY issue_label.issueId, label.name
		`) as { name: string; color: string; issueId: string }[];
		expect(labels).toEqual([
			{ name: "backend", color: "#428bca", issueId: "WOMBA-1" },
			{ name: "type::bug", color: "#dc143c", issueId: "WOMBA-1" },
			{ name: "docs", color: "#00b140", issueId: "WOMBA-2" },
		]);

		const cycles = (await sql`
			SELECT name, startDate, endDate FROM cycle
			WHERE projectId = 'WOMBA' ORDER BY startDate
		`) as { name: string; startDate: string; endDate: string }[];
		expect(cycles).toEqual([
			{
				name: "2026-11-02 – 2026-11-15",
				startDate: "2026-11-02",
				endDate: "2026-11-15",
			},
			{ name: "Sprint 7", startDate: "2026-11-16", endDate: "2026-11-29" },
		]);

		const [record] = (await sql`
			SELECT source, sourceKey, itemCount FROM import_record
			WHERE projectId = 'WOMBA'
		`) as { source: string; sourceKey: string; itemCount: number }[];
		expect(record).toEqual({
			source: "gitlab",
			sourceKey: PROJECT,
			itemCount: 3,
		});

		// What was read is used once.
		await expectCode(
			admin.client.gitlabImport.apply({
				workspaceId: WORKSPACE,
				snapshotId,
				mapping: {},
			}),
			"NOT_FOUND",
		);
	});

	test("the same project again is caught", async () => {
		process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
		stubGitlab();
		const { dryRun } = await fetchProject(admin, {
			baseUrl: BASE,
			project: PROJECT,
			token: TOKEN,
		});
		expect(dryRun.projects[0]).toMatchObject({
			alreadyImported: true,
			include: false,
		});
	});
});
