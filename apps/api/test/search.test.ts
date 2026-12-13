import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "search_tests";
const OTHER_WORKSPACE = "search_elsewhere";
const ALPHA = "SRA";
const BETA = "SRB";
const SECRET = "SRP";
const ELSEWHERE = "SRX";

function clientFor(token?: string) {
	const headers = new Headers(
		token ? { cookie: `auth_session=${token}` } : undefined,
	);
	return createRouterClient(router, {
		context: { headers, ip: "198.51.100.20" },
	});
}

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`search-${name}-${userCount}@example.test`,
		name,
		`search-${name}-${userCount}`,
		"correct-horse-battery",
	);
	return { id: user.id, client: clientFor(session.authSessionToken) };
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

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let owner: User;
let otherOwner: User;
let alphaMember: User;
let betaGuest: User;
let workspaceGuest: User;
let outsider: User;
let instanceAdmin: User;

const keys: Record<string, string> = {};

async function createProject(
	user: User,
	workspaceId: string,
	id: string,
	access: "public" | "private",
) {
	await user.client.project.create({
		id,
		name: `Project ${id}`,
		description: "",
		access,
		icon: "AppWindowIcon",
		workspaceId,
	});
}

async function createIssue(
	user: User,
	workspaceId: string,
	projectId: string,
	title: string,
) {
	const [state] = await user.client.states.find({ projectId });
	if (!state) throw new Error("Expected a state");
	const issue = await user.client.issue.create({
		title,
		description: "",
		state: state.id,
		workspaceId,
		projectId,
	});
	keys[title] = issue.id;
	return issue;
}

const search = (
	user: User,
	query: string,
	workspaceId = WORKSPACE,
	options?: { projectId?: string; order?: "updated" | "rank" },
) => user.client.issues.search({ workspaceId, query, ...options });
const idsOf = (results: { id: string }[]) => results.map((r) => r.id).sort();

beforeAll(async () => {
	owner = await createUser("owner");
	otherOwner = await createUser("other");
	alphaMember = await createUser("alpha");
	betaGuest = await createUser("betaguest");
	workspaceGuest = await createUser("wsguest");
	outsider = await createUser("outsider");
	instanceAdmin = await createUser("admin");
	await sql`UPDATE auth_user SET role = 'admin' WHERE id = ${instanceAdmin.id}`;

	await owner.client.workspace.create({ name: "Search tests" });
	await createProject(owner, WORKSPACE, ALPHA, "public");
	await createProject(owner, WORKSPACE, BETA, "public");
	await createProject(owner, WORKSPACE, SECRET, "private");

	await otherOwner.client.workspace.create({ name: "Search elsewhere" });
	await createProject(otherOwner, OTHER_WORKSPACE, ELSEWHERE, "public");

	await addMember(WORKSPACE, alphaMember.id, "member");
	await addMember(ALPHA, alphaMember.id, "member");
	await addMember(WORKSPACE, betaGuest.id, "guest");
	await addMember(BETA, betaGuest.id, "guest");
	await addMember(WORKSPACE, workspaceGuest.id, "guest");
	// In the other workspace's project, but not in this workspace.
	await addMember(ELSEWHERE, owner.id, "member");

	await createIssue(owner, WORKSPACE, ALPHA, "Fix the login button");
	await createIssue(owner, WORKSPACE, BETA, "Login page copy");
	await createIssue(owner, WORKSPACE, SECRET, "Login secrets rotation");
	await createIssue(otherOwner, OTHER_WORKSPACE, ELSEWHERE, "Login elsewhere");
	await createIssue(owner, WORKSPACE, ALPHA, "Reach 100% coverage");
	await createIssue(owner, WORKSPACE, ALPHA, "Reach 1000 coverage");
	await createIssue(owner, WORKSPACE, ALPHA, "Rename user_id");
	await createIssue(owner, WORKSPACE, ALPHA, "Rename userXid");
	await createIssue(owner, WORKSPACE, ALPHA, "Wow! Great");
	await createIssue(owner, WORKSPACE, ALPHA, "Wow Great");
	// More matches than one page holds.
	for (let i = 0; i < 52; i++) {
		await createIssue(owner, WORKSPACE, BETA, `Bulk item ${i}`);
	}
});

describe("issues.search", () => {
	test("finds by title, case-insensitively, across projects", async () => {
		const results = await search(owner, "LOGIN");
		expect(idsOf(results)).toEqual(
			[
				keys["Fix the login button"],
				keys["Login page copy"],
				keys["Login secrets rotation"],
			].sort() as string[],
		);
		const row = results.find((r) => r.id === keys["Login page copy"]);
		expect(row).toMatchObject({
			title: "Login page copy",
			projectId: BETA,
			projectName: `Project ${BETA}`,
			assignee: null,
			assigneeName: null,
		});
		expect(row?.stateName).toBeString();
	});

	test("finds an exact key, in any case", async () => {
		const key = keys["Login page copy"] as string;
		expect(idsOf(await search(owner, key))).toEqual([key]);
		expect(idsOf(await search(owner, key.toLowerCase()))).toEqual([key]);
		expect(idsOf(await search(owner, `  ${key}  `))).toEqual([key]);
	});

	test("returns the newest-updated first, and at most 50", async () => {
		const older = keys["Bulk item 0"] as string;
		await sql`UPDATE issue SET updatedAt = ${Date.now() + 60_000} WHERE id = ${older}`;

		const results = await search(owner, "bulk item");
		expect(results).toHaveLength(50);
		expect(results[0]?.id).toBe(older);
		const times = results.map((r) => r.updatedAt);
		expect(times).toEqual([...times].sort((a, b) => b - a));
	});

	test("filters by projectId before the limit and supports rank ordering", async () => {
		const alphaMatch = await createIssue(
			owner,
			WORKSPACE,
			ALPHA,
			"Bulk item in alpha",
		);
		await sql`UPDATE issue SET updatedAt = 1 WHERE id = ${alphaMatch.id}`;

		const filtered = await search(owner, "bulk item", WORKSPACE, {
			projectId: ALPHA,
		});
		expect(filtered.map((r) => r.id)).toEqual([alphaMatch.id]);

		const byRank = await search(owner, "bulk item", WORKSPACE, {
			projectId: BETA,
			order: "rank",
		});
		expect(byRank).toHaveLength(50);
		const ranks = byRank.map((r) => r.rank);
		expect(ranks).toEqual([...ranks].sort());
	});

	test("returns nothing for an empty or one-character query", async () => {
		expect(await search(owner, "")).toEqual([]);
		expect(await search(owner, "   ")).toEqual([]);
		expect(await search(owner, "l")).toEqual([]);
		expect(await search(owner, " l ")).toEqual([]);
	});

	test("reads typed punctuation as text, never as syntax", async () => {
		expect(idsOf(await search(owner, "100%"))).toContain(
			keys["Reach 100% coverage"] as string,
		);
		expect(idsOf(await search(owner, "user_id"))).toEqual([
			keys["Rename user_id"] as string,
		]);
		expect(idsOf(await search(owner, "wow!"))).toContain(
			keys["Wow! Great"] as string,
		);
		expect(await search(owner, "%%")).toEqual([]);
		expect(await search(owner, "__")).toEqual([]);
		// FTS5 operators and quotes are just words or separators here.
		expect(idsOf(await search(owner, 'login" NEAR(')).length).toBe(0);
		expect(idsOf(await search(owner, '"login" OR')).length).toBe(0);
		expect(idsOf(await search(owner, "login*"))).toHaveLength(3);
	});
});

describe("issues.search full text", () => {
	const PREFIX = "Fulltext";
	let inDescription: string;
	let inComment: string;
	let inTitle: string;

	beforeAll(async () => {
		const [state] = await owner.client.states.find({ projectId: ALPHA });
		if (!state) throw new Error("Expected a state");
		const create = async (title: string, description: string) =>
			(
				await owner.client.issue.create({
					title,
					description,
					state: state.id,
					workspaceId: WORKSPACE,
					projectId: ALPHA,
				})
			).id;
		inDescription = await create(
			`${PREFIX} described`,
			"The **marmalade** importer chokes on [big files](https://example.test/x).",
		);
		inComment = await create(`${PREFIX} discussed`, "");
		await owner.client.comments.create({
			issueId: inComment,
			body: `@[Owner](user:${owner.id}) seeing quokka errors after the deploy`,
		});
		inTitle = await create(`${PREFIX} quokka in the title`, "");
	});

	test("finds a word that appears only in a comment, with a snippet", async () => {
		const results = await search(owner, "quokka");
		const hit = results.find((r) => r.id === inComment);
		expect(hit?.match).toEqual({
			field: "comment",
			snippet: "@Owner seeing quokka errors after the deploy",
		});
	});

	test("starts a snippet a few words before the match", async () => {
		await owner.client.comments.create({
			issueId: inDescription,
			body: "one two three four five six seven eight bilby nine ten",
		});
		const [hit] = await search(owner, "bilby");
		expect(hit?.match).toEqual({
			field: "comment",
			snippet: "…six seven eight bilby nine ten",
		});
	});

	test("finds a word in the description, without its Markdown", async () => {
		const [hit] = await search(owner, "marmalade");
		expect(hit?.id).toBe(inDescription);
		expect(hit?.match).toEqual({
			field: "description",
			snippet: "The marmalade importer chokes on big files.",
		});
	});

	test("ranks title matches first", async () => {
		const results = await search(owner, "quokka");
		expect(results.map((r) => r.id)).toEqual([inTitle, inComment]);
		expect(results[0]?.match).toEqual({ field: "title" });
	});

	test("matches word prefixes and words spread over the item", async () => {
		expect(idsOf(await search(owner, "marma"))).toEqual([inDescription]);
		expect(idsOf(await search(owner, "discussed deploy"))).toEqual([inComment]);
	});

	test("marks an exact key match", async () => {
		const [hit] = await search(owner, inComment);
		expect(hit?.match).toEqual({ field: "key" });
	});

	test("follows comment edits and deletes", async () => {
		const comment = await owner.client.comments.create({
			issueId: inDescription,
			body: "wombat sighting",
		});
		expect(idsOf(await search(owner, "wombat"))).toEqual([inDescription]);

		await owner.client.comments.update({
			commentId: comment.id,
			body: "numbat sighting",
		});
		expect(await search(owner, "wombat")).toEqual([]);
		expect(idsOf(await search(owner, "numbat"))).toEqual([inDescription]);

		await owner.client.comments.delete({ id: comment.id });
		expect(await search(owner, "numbat")).toEqual([]);
	});

	test("follows title and description edits, and deleted items", async () => {
		const [state] = await owner.client.states.find({ projectId: ALPHA });
		const item = await owner.client.issue.create({
			title: `${PREFIX} editable`,
			description: "platypus",
			state: state?.id as string,
			workspaceId: WORKSPACE,
			projectId: ALPHA,
		});
		await owner.client.comments.create({ issueId: item.id, body: "echidna" });
		expect(idsOf(await search(owner, "platypus"))).toEqual([item.id]);

		await owner.client.issue.update({
			id: item.id,
			title: `${PREFIX} renamed`,
			description: "dingo",
		});
		expect(await search(owner, "platypus")).toEqual([]);
		expect(idsOf(await search(owner, "dingo"))).toEqual([item.id]);
		expect(idsOf(await search(owner, "echidna"))).toEqual([item.id]);

		await owner.client.issue.delete({ id: item.id });
		expect(await search(owner, "dingo")).toEqual([]);
		expect(await search(owner, "echidna")).toEqual([]);
	});

	test("never shows a comment match from a project the user can't read", async () => {
		const secret = await createIssue(
			owner,
			WORKSPACE,
			SECRET,
			"Private follow-up",
		);
		await owner.client.comments.create({
			issueId: secret.id,
			body: "the axolotl plan",
		});
		expect(idsOf(await search(owner, "axolotl"))).toEqual([secret.id]);
		expect(await search(alphaMember, "axolotl")).toEqual([]);
		expect(await search(instanceAdmin, "axolotl")).toEqual([]);
		expect(await search(otherOwner, "axolotl", OTHER_WORKSPACE)).toEqual([]);
	});
});

describe("issues.search access", () => {
	test("never returns items from another workspace", async () => {
		const results = await search(owner, "login");
		expect(idsOf(results)).not.toContain(keys["Login elsewhere"]);
		expect(await search(owner, keys["Login elsewhere"] as string)).toEqual([]);
		// And the other workspace only sees its own.
		expect(idsOf(await search(otherOwner, "login", OTHER_WORKSPACE))).toEqual([
			keys["Login elsewhere"] as string,
		]);
	});

	test("never returns items from a private project the user isn't in", async () => {
		const results = await search(alphaMember, "login");
		expect(idsOf(results)).toEqual([keys["Fix the login button"] as string]);
		expect(
			await search(alphaMember, keys["Login secrets rotation"] as string),
		).toEqual([]);
	});

	test("skips public projects the user hasn't joined", async () => {
		expect(
			await search(alphaMember, keys["Login page copy"] as string),
		).toEqual([]);
		expect(
			await search(alphaMember, "login", WORKSPACE, { projectId: BETA }),
		).toEqual([]);
	});

	test("guests only see the projects they're a guest of", async () => {
		expect(idsOf(await search(betaGuest, "login"))).toEqual([
			keys["Login page copy"] as string,
		]);
		expect(await search(workspaceGuest, "login")).toEqual([]);
	});

	test("instance admins see public projects, but not private ones they aren't in", async () => {
		expect(idsOf(await search(instanceAdmin, "login"))).toEqual(
			[
				keys["Fix the login button"],
				keys["Login page copy"],
			].sort() as string[],
		);
		expect(
			await search(instanceAdmin, keys["Login secrets rotation"] as string),
		).toEqual([]);

		await addMember(SECRET, instanceAdmin.id, "member");
		expect(idsOf(await search(instanceAdmin, "login"))).toContain(
			keys["Login secrets rotation"] as string,
		);
		await sql`DELETE FROM auth_space_member WHERE spaceId = ${SECRET} AND userId = ${instanceAdmin.id}`;
	});

	test("marks results from archived projects", async () => {
		await sql`UPDATE project SET archivedAt = ${Date.now()} WHERE id = ${ALPHA}`;
		try {
			const results = await search(owner, "login");
			const archived = results.find((r) => r.projectId === ALPHA);
			const live = results.find((r) => r.projectId === BETA);
			expect(archived?.projectArchived).toBe(true);
			expect(live?.projectArchived).toBe(false);
		} finally {
			await sql`UPDATE project SET archivedAt = NULL WHERE id = ${ALPHA}`;
		}
	});

	test("rejects users from another workspace", async () => {
		await expectCode(search(outsider, "login"), "NOT_FOUND");
		await expectCode(search(otherOwner, "login"), "NOT_FOUND");
	});

	test("rejects signed-out callers", async () => {
		await expectCode(
			clientFor().issues.search({ workspaceId: WORKSPACE, query: "login" }),
			"UNAUTHORIZED",
		);
	});

	test("rejects an unknown workspace", () =>
		expectCode(search(owner, "login", "no_such_workspace"), "NOT_FOUND"));
});

describe("issues.findByIds", () => {
	const key = (title: string) => keys[title] as string;
	const findByIds = (user: User, ids: string[], workspaceId = WORKSPACE) =>
		user.client.issues.findByIds({ workspaceId, ids });
	const found = async (user: User, ids: string[]) =>
		(await findByIds(user, ids)).map((issue) => issue.id);

	test("answers in the order asked, with current details", async () => {
		const ids = [key("Login page copy"), key("Fix the login button")];
		expect(await found(owner, ids)).toEqual(ids);
		expect(await found(owner, [...ids].reverse())).toEqual([...ids].reverse());

		const [first] = await findByIds(owner, ids);
		expect(first).toMatchObject({
			title: "Login page copy",
			projectName: `Project ${BETA}`,
			projectArchived: false,
		});
		expect(first?.stateName).toBeString();
	});

	test("lists a repeated id once", async () => {
		const id = key("Login page copy");
		expect(await found(owner, [id, id])).toEqual([id]);
	});

	test("answers nothing for no ids", async () => {
		expect(await findByIds(owner, [])).toEqual([]);
	});

	test("leaves out deleted items", async () => {
		const deleted = await createIssue(owner, WORKSPACE, ALPHA, "Gone soon");
		await owner.client.issue.delete({ id: deleted.id });
		const kept = key("Fix the login button");
		expect(await found(owner, [deleted.id, kept])).toEqual([kept]);
	});

	test("leaves out what the search wouldn't show", async () => {
		const open = key("Fix the login button");
		const secret = key("Login secrets rotation");
		const unjoined = key("Login page copy");
		const elsewhere = key("Login elsewhere");

		expect(
			await found(alphaMember, [open, secret, unjoined, elsewhere]),
		).toEqual([open]);
		expect(await found(workspaceGuest, [open])).toEqual([]);
		expect(await found(instanceAdmin, [secret, unjoined])).toEqual([unjoined]);
		expect(await found(owner, [elsewhere])).toEqual([]);
	});

	test("rejects people outside the workspace and signed-out callers", async () => {
		const ids = [key("Fix the login button")];
		await expectCode(findByIds(outsider, ids), "NOT_FOUND");
		await expectCode(
			clientFor().issues.findByIds({ workspaceId: WORKSPACE, ids }),
			"UNAUTHORIZED",
		);
	});

	test("rejects more ids than a page of results", () =>
		expectCode(
			findByIds(
				owner,
				Array.from({ length: 51 }, (_, i) => `SRA-${i}`),
			),
			"BAD_REQUEST",
		));
});

describe("issues.search filters", () => {
	const PREFIX = "Tokened";
	const ids: Record<string, string> = {};

	async function tokened(
		name: string,
		projectId: string,
		changes: { assignee?: string; dueDate?: string; done?: boolean } & Partial<{
			type: "bug";
			priority: "high";
		}>,
	) {
		const issue = await createIssue(
			owner,
			WORKSPACE,
			projectId,
			`${PREFIX} ${name}`,
		);
		const states = await owner.client.states.find({ projectId });
		const done = states.find((state) => state.group === "completed");
		await owner.client.issue.update({
			id: issue.id,
			assignee: changes.assignee,
			dueDate: changes.dueDate,
			type: changes.type,
			priority: changes.priority,
			state: changes.done ? done?.id : undefined,
		});
		ids[name] = issue.id;
		return issue;
	}

	const find = (query: string, today?: string) =>
		owner.client.issues.search({ workspaceId: WORKSPACE, query, today });
	const named = async (query: string, today?: string) =>
		idsOf(await find(query, today));
	const expectIds = async (query: string, names: string[], today?: string) =>
		expect(await named(query, today)).toEqual(
			names.map((name) => ids[name] as string).sort(),
		);
	const rejects = (query: string, message: string, user = owner) =>
		expect(
			user.client.issues.search({ workspaceId: WORKSPACE, query }),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: expect.stringContaining(message),
		});

	beforeAll(async () => {
		const mine = await tokened("overdue mine", ALPHA, {
			assignee: owner.id,
			dueDate: "2020-01-01",
			type: "bug",
			priority: "high",
		});
		await tokened("overdue theirs", ALPHA, {
			assignee: alphaMember.id,
			dueDate: "2020-01-01",
		});
		await tokened("done mine", ALPHA, {
			assignee: owner.id,
			dueDate: "2020-01-01",
			done: true,
		});
		await tokened("future mine", BETA, {
			assignee: owner.id,
			dueDate: "2099-01-01",
		});
		await tokened("unassigned", BETA, {});

		const api = await owner.client.labels.create({
			projectId: ALPHA,
			name: "API",
			color: "#3366ff",
		});
		await owner.client.issue.setLabels({ id: mine.id, labelIds: [api.id] });
		await owner.client.labels.create({
			projectId: SECRET,
			name: "Hush",
			color: "#3366ff",
		});
	});

	test("assignee:me is:overdue finds only the caller's overdue open items", async () => {
		await expectIds("assignee:me is:overdue", ["overdue mine"]);
	});

	test("assignee: takes a member's name or email, or none", async () => {
		await expectIds(`${PREFIX} assignee:alpha`, ["overdue theirs"]);
		const [user] = (await sql`
			SELECT email FROM auth_user WHERE id = ${alphaMember.id}
		`) as { email: string }[];
		const email = user?.email ?? "";
		await expectIds(`${PREFIX} assignee:${email.toUpperCase()}`, [
			"overdue theirs",
		]);
		await expectIds(`${PREFIX} assignee:none`, ["unassigned"]);
	});

	test("label: matches a label's name in any case", async () => {
		await expectIds(`${PREFIX} label:api`, ["overdue mine"]);
	});

	test("state: matches a state's name, quoted when it has spaces", async () => {
		const [done] = (
			await owner.client.states.find({ projectId: ALPHA })
		).filter((state) => state.group === "completed");
		await expectIds(`${PREFIX} state:"${done?.name}"`, ["done mine"]);
		await expectIds(`${PREFIX} state:${done?.name.toLowerCase()}`, [
			"done mine",
		]);
	});

	test("type: and priority: match exactly", async () => {
		await expectIds(`${PREFIX} type:bug`, ["overdue mine"]);
		await expectIds(`${PREFIX} priority:HIGH`, ["overdue mine"]);
	});

	test("project: matches a project's key", async () => {
		await expectIds(`${PREFIX} project:${BETA.toLowerCase()}`, [
			"future mine",
			"unassigned",
		]);
	});

	test("is:open leaves out completed and cancelled items", async () => {
		await expectIds(`${PREFIX} is:open`, [
			"overdue mine",
			"overdue theirs",
			"future mine",
			"unassigned",
		]);
	});

	test("is:overdue counts from the caller's day", async () => {
		await expectIds(`${PREFIX} is:overdue`, ["overdue mine", "overdue theirs"]);
		await expectIds(`${PREFIX} is:overdue`, [], "2019-12-31");
		await expectIds(
			`${PREFIX} is:overdue`,
			["overdue mine", "overdue theirs", "future mine"],
			"2099-01-02",
		);
	});

	test("a key given twice matches either value; different keys all apply", async () => {
		await expectIds("assignee:me assignee:alpha is:overdue", [
			"overdue mine",
			"overdue theirs",
		]);
		await expectIds(`${PREFIX} project:${ALPHA} assignee:me`, [
			"overdue mine",
			"done mine",
		]);
	});

	test("the free text still searches as before", async () => {
		await expectIds("theirs is:overdue", ["overdue theirs"]);
		expect(await named("no-such-words-here is:open")).toEqual([]);
	});

	test("other prefixes stay part of the text", async () => {
		expect(await find("foo:bar")).toEqual([]);
	});

	test("explains a filter it can't use instead of finding nothing", async () => {
		await rejects(
			"type:feature",
			"No project here has a work item type named “feature”",
		);
		await rejects("priority:soon", "priority:soon isn't one of");
		await rejects("is:late", "is:late isn't one of is:open, is:overdue");
		await rejects("label:", "Give label: a value");
		await rejects("label:nope", "No project here has a label named “nope”");
		await rejects("state:nope", "No project here has a state named “nope”");
		await rejects("project:NOPE", "No project here has the key “NOPE”");
		await rejects("assignee:nobody", "No member of this workspace");
		// A label only a private project has is unknown to people outside it.
		await expectIds(`${PREFIX} label:hush`, []);
		await rejects("label:hush", "No project here has a label", alphaMember);
	});
});

describe("issues.search by cycle, module and dates, and excluding", () => {
	const PREFIX = "Planned";
	const ids: Record<string, string> = {};
	const at = (day: string) => Date.parse(`${day}T12:00:00Z`);

	const find = (query: string, today?: string) =>
		owner.client.issues.search({ workspaceId: WORKSPACE, query, today });
	const expectIds = async (query: string, names: string[], today?: string) =>
		expect(idsOf(await find(query, today))).toEqual(
			names.map((name) => ids[name] as string).sort(),
		);
	const rejects = (query: string, message: string) =>
		expect(find(query)).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: expect.stringContaining(message),
		});

	beforeAll(async () => {
		const sprint = await owner.client.cycles.create({
			projectId: ALPHA,
			name: "Sprint Nine",
			startDate: "2026-11-01",
			endDate: "2026-11-14",
		});
		const next = await owner.client.cycles.create({
			projectId: ALPHA,
			name: "Sprint Ten",
			startDate: "2026-11-15",
			endDate: "2026-11-28",
		});
		const billing = await owner.client.modules.create({
			projectId: ALPHA,
			name: "Billing",
		});
		const items: [string, string | null, string | null, string, string][] = [
			// name, cycle, module, created, updated
			["nine billing", sprint.id, billing.id, "2026-10-01", "2026-11-02"],
			["ten", next.id, null, "2026-10-15", "2026-11-20"],
			["loose", null, null, "2026-11-01", "2026-11-01"],
		];
		for (const [name, cycleId, moduleId, created, updated] of items) {
			const issue = await createIssue(
				owner,
				WORKSPACE,
				ALPHA,
				`${PREFIX} ${name}`,
			);
			await owner.client.issue.update({ id: issue.id, cycleId, moduleId });
			await sql`UPDATE issue SET createdAt = ${at(created)}, updatedAt = ${at(updated)}
				WHERE id = ${issue.id}`;
			ids[name] = issue.id;
		}
	});

	test("cycle: takes a cycle's name, current or none", async () => {
		await expectIds(`${PREFIX} cycle:"sprint nine"`, ["nine billing"]);
		await expectIds(`${PREFIX} cycle:current`, ["ten"], "2026-11-20");
		await expectIds(`${PREFIX} cycle:current`, [], "2026-12-20");
		await expectIds(`${PREFIX} cycle:none`, ["loose"]);
	});

	test("module: takes a module's name or none", async () => {
		await expectIds(`${PREFIX} module:billing`, ["nine billing"]);
		await expectIds(`${PREFIX} module:none`, ["ten", "loose"]);
	});

	test("created: and updated: compare whole UTC days, and bounds make a range", async () => {
		await expectIds(`${PREFIX} created:2026-11-01`, ["loose"]);
		await expectIds(`${PREFIX} created:<2026-10-15`, ["nine billing"]);
		await expectIds(`${PREFIX} created:<=2026-10-15`, ["nine billing", "ten"]);
		await expectIds(`${PREFIX} created:>2026-10-15`, ["loose"]);
		await expectIds(`${PREFIX} created:>=2026-10-15`, ["ten", "loose"]);
		await expectIds(`${PREFIX} updated:>=2026-11-02 updated:<2026-11-20`, [
			"nine billing",
		]);
	});

	test("a minus before a filter leaves out what it matches", async () => {
		await expectIds(`${PREFIX} -module:billing`, ["ten", "loose"]);
		// An item with no cycle isn't in Sprint Nine, so it stays.
		await expectIds(`${PREFIX} -cycle:"Sprint Nine"`, ["ten", "loose"]);
		await expectIds(`${PREFIX} -cycle:none -cycle:"sprint ten"`, [
			"nine billing",
		]);
		await expectIds(`${PREFIX} -created:<2026-10-15`, ["ten", "loose"]);
		await expectIds(`${PREFIX} cycle:"sprint nine" -module:billing`, []);
	});

	test("a minus before plain text stays text", async () => {
		expect(await find("-loose")).toEqual(await find("loose"));
		await expectIds(`${PREFIX} -loose`, ["loose"]);
	});

	test("explains a cycle, module or day it can't use", async () => {
		await rejects("cycle:nope", "No project here has a cycle named “nope”");
		await rejects("-module:nope", "No project here has a module named “nope”");
		await rejects("created:yesterday", "created:yesterday isn't a day");
		await rejects("updated:>2026-02-30", "isn't a day");
		await rejects("-cycle:", "Give cycle: a value");
	});
});
