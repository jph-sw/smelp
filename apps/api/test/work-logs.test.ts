import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "work_log_tests";
const PROJECT = "WLG";
const OTHER_PROJECT = "WLO";

async function createUser(name: string) {
	const { session, user } = await auth.signUp(
		`wl-${name}@example.test`,
		name,
		`wl-${name}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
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

let admin: User;
let alice: User;
let bob: User;
let todo: string;

const newItem = (title = "An item") =>
	admin.client.issue.create({
		title,
		description: "",
		state: todo,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});

const total = async (issueId: string) =>
	(await admin.client.workLogs.find({ issueId })).reduce(
		(sum, entry) => sum + entry.minutes,
		0,
	);

beforeAll(async () => {
	admin = await createUser("admin");
	alice = await createUser("alice");
	bob = await createUser("bob");
	await admin.client.workspace.create({ name: "Work log tests" });
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	for (const user of [alice, bob]) {
		await addMember(WORKSPACE, user.id, "member");
		await addMember(PROJECT, user.id, "member");
	}
	const states = await admin.client.states.find({ projectId: PROJECT });
	const found = states.find((state) => state.name === "Todo");
	if (!found) throw new Error("No Todo state");
	todo = found.id;
});

describe("time tracking switch", () => {
	test("is off for a new project, which takes no time and lists none", async () => {
		const project = await admin.client.project.find({ projectId: PROJECT });
		expect(project.timeTracking).toBe(0);
		const item = await newItem();
		await expect(
			alice.client.workLogs.create({
				issueId: item.id,
				minutes: 30,
				day: "2026-12-01",
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(await alice.client.workLogs.find({ issueId: item.id })).toEqual([]);
	});

	test("only a project admin turns it on", async () => {
		await expect(
			alice.client.project.update({ projectId: PROJECT, timeTracking: true }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		const project = await admin.client.project.update({
			projectId: PROJECT,
			timeTracking: true,
		});
		expect(project.timeTracking).toBe(1);
	});
});

describe("logging time", () => {
	test("a member logs, edits and deletes their own time", async () => {
		const item = await newItem();
		const entry = await alice.client.workLogs.create({
			issueId: item.id,
			minutes: 90,
			day: "2026-12-10",
			note: "  Pairing on the parser  ",
		});
		expect(entry).toMatchObject({
			userId: alice.id,
			userName: "wl-alice",
			minutes: 90,
			day: "2026-12-10",
			note: "Pairing on the parser",
		});
		expect(await total(item.id)).toBe(90);

		const edited = await alice.client.workLogs.update({
			id: entry.id,
			minutes: 120,
		});
		expect(edited).toMatchObject({ minutes: 120, note: entry.note });
		expect(await total(item.id)).toBe(120);

		await alice.client.workLogs.update({ id: entry.id, note: "" });
		const [cleared] = await alice.client.workLogs.find({ issueId: item.id });
		expect(cleared?.note).toBeNull();

		await alice.client.workLogs.delete({ id: entry.id });
		expect(await total(item.id)).toBe(0);
	});

	test("a member can't change someone else's time, a project admin can", async () => {
		const item = await newItem();
		const entry = await alice.client.workLogs.create({
			issueId: item.id,
			minutes: 45,
			day: "2026-12-10",
		});
		await expect(
			bob.client.workLogs.update({ id: entry.id, minutes: 5 }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			bob.client.workLogs.delete({ id: entry.id }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });

		await admin.client.workLogs.update({ id: entry.id, minutes: 60 });
		expect(await total(item.id)).toBe(60);
		await admin.client.workLogs.delete({ id: entry.id });
		expect(await total(item.id)).toBe(0);
	});

	test("refuses a duration or day that isn't real", async () => {
		const item = await newItem();
		for (const input of [
			{ minutes: 0, day: "2026-12-10" },
			{ minutes: 1.5, day: "2026-12-10" },
			{ minutes: 30, day: "2026-02-30" },
			{ minutes: 30, day: "10.12.2026" },
		]) {
			await expect(
				alice.client.workLogs.create({ issueId: item.id, ...input }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		}
	});

	test("lists entries by day, oldest first", async () => {
		const item = await newItem();
		await alice.client.workLogs.create({
			issueId: item.id,
			minutes: 10,
			day: "2026-12-11",
		});
		await bob.client.workLogs.create({
			issueId: item.id,
			minutes: 20,
			day: "2026-12-09",
		});
		const days = (await admin.client.workLogs.find({ issueId: item.id })).map(
			(entry) => entry.day,
		);
		expect(days).toEqual(["2026-12-09", "2026-12-11"]);
	});
});

describe("logs follow their item", () => {
	test("to the trash and back", async () => {
		const item = await newItem();
		await alice.client.workLogs.create({
			issueId: item.id,
			minutes: 30,
			day: "2026-12-10",
		});
		await admin.client.issue.delete({ id: item.id });
		await expect(
			admin.client.workLogs.find({ issueId: item.id }),
		).rejects.toThrow();
		await admin.client.issue.restore({ id: item.id });
		expect(await total(item.id)).toBe(30);
	});

	test("to another project", async () => {
		await admin.client.project.update({
			projectId: OTHER_PROJECT,
			timeTracking: true,
		});
		const item = await newItem();
		await alice.client.workLogs.create({
			issueId: item.id,
			minutes: 75,
			day: "2026-12-10",
		});
		const moved = await admin.client.issue.move({
			id: item.id,
			projectId: OTHER_PROJECT,
		});
		expect(moved.id).not.toBe(item.id);
		expect(await total(moved.id)).toBe(75);
	});
});
