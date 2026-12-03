import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { formToken, MIN_FORM_MS } = await import("../src/routes/intake");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "intake_notify_tests";
const PROJECT = "INN";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const displayName = `inn-${name}-${userCount}`;
	const { session, user } = await auth.signUp(
		`${displayName}@example.test`,
		name,
		displayName,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	// An address of its own, so reports here don't use up another file's limits.
	const ip = `192.0.2.${userCount}`;
	return {
		id: user.id,
		displayName,
		client: createRouterClient(router, { context: { headers, ip } }),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let owner: User;
let member: User;
let guest: User;
let outsider: User;
let instanceAdmin: User;

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

const report = (client: User["client"], title: string) =>
	client.intake.submit({ projectId: PROJECT, title, description: "" });

const triageRows = async (user: User) =>
	(
		await user.client.notifications.find({ workspaceId: WORKSPACE })
	).notifications.filter((row) => row.type === "intake_report");

beforeAll(async () => {
	owner = await createUser("owner");
	member = await createUser("member");
	guest = await createUser("guest");
	outsider = await createUser("outsider");
	instanceAdmin = await createUser("admin");
	await sql`UPDATE auth_user SET role = 'admin' WHERE id = ${instanceAdmin.id}`;

	await owner.client.workspace.create({ name: "Intake notify tests" });
	await owner.client.project.create({
		id: PROJECT,
		name: "Intake notify",
		description: "",
		access: "public",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	await addMember(WORKSPACE, member.id, "member");
	await addMember(PROJECT, member.id, "member");
	await addMember(WORKSPACE, guest.id, "guest");
	await addMember(PROJECT, guest.id, "guest");

	await instanceAdmin.client.instance.update({ publicAccess: true });
	await owner.client.workspace.update({ workspaceId: WORKSPACE, public: true });
	await owner.client.project.update({
		projectId: PROJECT,
		intake: true,
		anonymousIntake: true,
	});
});

// Every test file shares one database, so the public switches go back off.
afterAll(async () => {
	await owner.client.workspace.update({
		workspaceId: WORKSPACE,
		public: false,
	});
	await instanceAdmin.client.instance.update({ publicAccess: false });
});

describe("intake notifications", () => {
	test("a report reaches the inbox of everyone who can triage it, and nobody else", async () => {
		await report(guest.client, "The board loses my filter");

		for (const triager of [owner, member]) {
			const [row, ...rest] = await triageRows(triager);
			expect(rest).toEqual([]);
			expect(row).toMatchObject({
				type: "intake_report",
				issueId: null,
				projectId: PROJECT,
				title: "The board loses my filter",
				actorId: guest.id,
				actorName: guest.displayName,
				readAt: null,
			});
		}
		// The reporter, a guest who can't triage, and people outside the project.
		expect(await triageRows(guest)).toEqual([]);
		expect(
			(await outsider.client.notifications.find({ workspaceId: WORKSPACE }))
				.notifications,
		).toEqual([]);
		const adminRows = await sql`
			SELECT id FROM notification WHERE userId = ${instanceAdmin.id}
		`;
		expect(adminRows).toEqual([]);
	});

	test("newer reports refresh one row per project, unread again, rather than adding rows", async () => {
		const [before] = await triageRows(member);
		if (!before) throw new Error("expected a triage notification");
		await member.client.notifications.markRead({ id: before.id });

		await report(outsider.client, "Export drops labels");
		await report(outsider.client, "Export drops cycles");

		const rows = await triageRows(member);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: before.id,
			title: "Export drops cycles",
			actorId: outsider.id,
			readAt: null,
		});
	});

	test("a visitor's report is from nobody in particular", async () => {
		const visitor = createRouterClient(router, {
			context: { headers: new Headers(), ip: "192.0.2.200" },
		});
		await visitor.intake.submit({
			projectId: PROJECT,
			title: "Signed-out report",
			description: "",
			formToken: formToken(PROJECT, Date.now() - MIN_FORM_MS - 1_000),
		});
		const [row] = await triageRows(owner);
		expect(row).toMatchObject({
			title: "Signed-out report",
			actorId: null,
			actorName: null,
		});
	});

	test("someone who turned the inbox off for reports isn't told", async () => {
		await sql`DELETE FROM notification WHERE userId = ${member.id}`;
		await member.client.auth.updateNotificationPreferences({
			intake_report: { inbox: false },
		});
		try {
			await report(guest.client, "Quiet please");
			expect(await triageRows(member)).toEqual([]);
			expect((await triageRows(owner))[0]?.title).toBe("Quiet please");
		} finally {
			await member.client.auth.updateNotificationPreferences({
				intake_report: { inbox: true },
			});
		}
	});
});
