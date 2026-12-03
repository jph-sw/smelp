import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { calendarFeedResponse, escapeText, foldLine, renderCalendar } =
	await import("../src/lib/calendar-feed");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "calendar_feed_tests";
const PROJECT = "CAL";
const HIDDEN = "CALX";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`cal-${name}-${userCount}@example.test`,
		name,
		`cal-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
		host: "smelp.example.test",
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.31" },
		}),
	};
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

function fetchFeed(url: string, method = "GET") {
	const { pathname } = new URL(url);
	const file = pathname.split("/").pop() ?? "";
	return calendarFeedResponse(new Request(url, { method }), file);
}

let admin: User;
let member: User;
let assignedKey: string;
let hiddenKey: string;

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");

	await admin.client.workspace.create({ name: "Calendar feed tests" });
	for (const id of [PROJECT, HIDDEN]) {
		await admin.client.project.create({
			id,
			name: id === PROJECT ? "Calendar" : "Hidden",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	await addMember(WORKSPACE, member.id, "member");
	await addMember(PROJECT, member.id, "member");

	const [state] = await admin.client.states.find({ projectId: PROJECT });
	if (!state) throw new Error("The project has no states");
	const assigned = await admin.client.issue.create({
		title: "Ship it, finally; today",
		description: "",
		state: state.id,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});
	assignedKey = assigned.id;
	await admin.client.issue.update({
		id: assignedKey,
		assignee: member.id,
		dueDate: "2026-12-31",
	});
	await admin.client.issue.create({
		title: "Nobody's item",
		description: "",
		state: state.id,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});
	await admin.client.cycles.create({
		projectId: PROJECT,
		name: "Sprint 1",
		startDate: "2026-12-01",
		endDate: "2026-12-14",
	});

	// The member watches an item in a project they can't read: it must stay out.
	const [hiddenState] = await admin.client.states.find({ projectId: HIDDEN });
	if (!hiddenState) throw new Error("The project has no states");
	const hidden = await admin.client.issue.create({
		title: "Secret",
		description: "",
		state: hiddenState.id,
		workspaceId: WORKSPACE,
		projectId: HIDDEN,
	});
	hiddenKey = hidden.id;
	await admin.client.issue.update({ id: hiddenKey, dueDate: "2026-12-20" });
	await sql`INSERT INTO issue_watcher ${sql({ issueId: hiddenKey, userId: member.id, createdAt: Date.now() })}`;
});

describe("calendar feed", () => {
	test("has no address until one is made", async () => {
		expect(await member.client.calendarFeed.find()).toBeNull();
	});

	test("serves the due dates someone is assigned and their projects' cycles", async () => {
		const created = await member.client.calendarFeed.create();
		expect(created.url).toMatch(
			/^http:\/\/smelp\.example\.test\/ics\/[A-Za-z0-9_-]{43}\.ics$/,
		);
		expect(await member.client.calendarFeed.find()).toEqual({
			createdAt: created.createdAt,
		});

		const response = await fetchFeed(created.url);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(
			"text/calendar; charset=utf-8",
		);
		const body = await response.text();
		expect(body.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
		expect(body.endsWith("END:VCALENDAR\r\n")).toBe(true);

		const unfolded = body.replace(/\r\n /g, "");
		expect(unfolded).toContain(`UID:item-${assignedKey}@smelp.example.test`);
		expect(unfolded).toContain("DTSTART;VALUE=DATE:20261231");
		expect(unfolded).toContain("DTEND;VALUE=DATE:20270101");
		expect(unfolded).toContain(
			`SUMMARY:${assignedKey} Ship it\\, finally\\; today`,
		);
		expect(unfolded).toContain(
			`URL:http://smelp.example.test/${WORKSPACE}/browse/${assignedKey}`,
		);
		expect(unfolded).toMatch(/LAST-MODIFIED:\d{8}T\d{6}Z/);
		expect(unfolded).toContain("SUMMARY:Calendar: Sprint 1");
		expect(unfolded).toContain("DTSTART;VALUE=DATE:20261201");
		expect(unfolded).toContain("DTEND;VALUE=DATE:20261215");
		expect(unfolded).not.toContain("Nobody's item");
		expect(unfolded).not.toContain(hiddenKey);
		expect(unfolded).not.toContain("Secret");
	});

	test("stops serving the old address once it's regenerated", async () => {
		const first = await member.client.calendarFeed.create();
		const second = await member.client.calendarFeed.create();
		expect((await fetchFeed(first.url)).status).toBe(404);
		expect((await fetchFeed(second.url)).status).toBe(200);

		await member.client.calendarFeed.remove();
		expect((await fetchFeed(second.url)).status).toBe(404);
		expect(await member.client.calendarFeed.find()).toBeNull();
	});

	test("refuses unknown tokens and other methods", async () => {
		expect(
			(await fetchFeed("http://localhost/ics/not-a-token.ics")).status,
		).toBe(404);
		expect((await fetchFeed("http://localhost/ics/.ics")).status).toBe(404);
		const created = await admin.client.calendarFeed.create();
		expect((await fetchFeed(created.url, "POST")).status).toBe(405);
		const head = await fetchFeed(created.url, "HEAD");
		expect(head.status).toBe(200);
		expect(await head.text()).toBe("");
	});

	test("needs a browser session to manage the address", async () => {
		const outsider = createRouterClient(router, {
			context: { headers: new Headers(), ip: "198.51.100.32" },
		});
		await expect(outsider.calendarFeed.create()).rejects.toThrow();
	});
});

describe("iCalendar text", () => {
	test("escapes special characters", () => {
		expect(escapeText("a\\b;c,d\ne")).toBe("a\\\\b\\;c\\,d\\ne");
	});

	test("folds long lines without splitting characters", () => {
		const folded = foldLine(`SUMMARY:${"é".repeat(60)}`);
		for (const line of folded.split("\r\n")) {
			expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
		}
		expect(folded.replace(/\r\n /g, "")).toBe(`SUMMARY:${"é".repeat(60)}`);
	});

	test("renders an empty calendar", () => {
		expect(renderCalendar([])).toBe(
			"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//smelp//Calendar feed//EN\r\nCALSCALE:GREGORIAN\r\nX-WR-CALNAME:smelp\r\nEND:VCALENDAR\r\n",
		);
	});
});
