import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "intake_tests";
const PROJECT = "INT";
const CLOSED_PROJECT = "INC";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string, ip = "198.51.100.40") {
	userCount += 1;
	const displayName = `in-${name}-${userCount}`;
	const { session, user } = await auth.signUp(
		`${displayName}@example.test`,
		name,
		displayName,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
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
const anonymous = createRouterClient(router, {
	context: { headers: new Headers(), ip: "198.51.100.41" },
});

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

const report = (client: User["client"], title = "The board loses my filter") =>
	client.intake.submit({
		projectId: PROJECT,
		title,
		description: "Steps: open the board, reload.",
	});

beforeAll(async () => {
	owner = await createUser("owner");
	member = await createUser("member");
	guest = await createUser("guest");
	outsider = await createUser("outsider");
	instanceAdmin = await createUser("admin");
	await sql`UPDATE auth_user SET role = 'admin' WHERE id = ${instanceAdmin.id}`;

	await owner.client.workspace.create({ name: "Intake tests" });
	for (const id of [PROJECT, CLOSED_PROJECT]) {
		await owner.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	await addMember(WORKSPACE, member.id, "member");
	await addMember(PROJECT, member.id, "member");
	await addMember(PROJECT, guest.id, "guest");

	await instanceAdmin.client.instance.update({ publicAccess: true });
	await owner.client.workspace.update({
		workspaceId: WORKSPACE,
		public: true,
	});
	await owner.client.project.update({ projectId: PROJECT, intake: true });
});

// Every test file shares one database, so the public switches go back off.
afterAll(async () => {
	await owner.client.workspace.update({
		workspaceId: WORKSPACE,
		public: false,
	});
	await instanceAdmin.client.instance.update({ publicAccess: false });
});

describe("intake", () => {
	test("intake is off for a new project and only its admins turn it on", async () => {
		expect(
			(await owner.client.project.find({ projectId: CLOSED_PROJECT })).intake,
		).toBe(0);
		expect(
			(await owner.client.project.find({ projectId: PROJECT })).intake,
		).toBe(1);
		await expectCode(
			member.client.project.update({ projectId: CLOSED_PROJECT, intake: true }),
			"FORBIDDEN",
		);
	});

	test("a guest's report waits in triage, off the board, until a member accepts it", async () => {
		const { id } = await report(guest.client);

		const queue = await member.client.intake.find({ projectId: PROJECT });
		expect(queue.find((r) => r.id === id)).toMatchObject({
			title: "The board loses my filter",
			reporterId: guest.id,
			reporterName: guest.displayName,
			status: "pending",
		});
		const titles = async () =>
			(await member.client.issues.find({ projectId: PROJECT })).items.map(
				(issue) => issue.title,
			);
		expect(await titles()).not.toContain("The board loses my filter");

		const { issueId } = await member.client.intake.accept({ id });
		const issue = await member.client.issue.find({ issueId });
		expect(issue.title).toBe("The board loses my filter");
		expect(issue.description).toBe(
			`Steps: open the board, reload.\n\nReported by ${guest.displayName} through intake.`,
		);
		const states = await member.client.states.find({ projectId: PROJECT });
		expect(states.find((state) => state.id === issue.state)?.group).toBe(
			"backlog",
		);
		expect(await titles()).toContain("The board loses my filter");
		expect(
			(await member.client.intake.find({ projectId: PROJECT })).map(
				(r) => r.id,
			),
		).not.toContain(id);

		const watchers = (await sql`
			SELECT userId FROM issue_watcher WHERE issueId = ${issueId}
		`) as { userId: string }[];
		expect(watchers.map((w) => w.userId)).toContain(guest.id);

		await expectCode(member.client.intake.accept({ id }), "CONFLICT");
		await expectCode(member.client.intake.decline({ id }), "CONFLICT");
	});

	test("a signed-in outsider may report to a public project, and a declined report makes no work item", async () => {
		const before = (await member.client.issues.find({ projectId: PROJECT }))
			.items.length;
		const { id } = await report(outsider.client, "Typo on the sign-in page");
		await member.client.intake.decline({ id });
		expect(
			(await member.client.intake.find({ projectId: PROJECT })).map(
				(r) => r.id,
			),
		).not.toContain(id);
		expect(
			(await member.client.issues.find({ projectId: PROJECT })).items.length,
		).toBe(before);
		const [row] = (await sql`
			SELECT status, reviewedBy FROM intake_report WHERE id = ${id}
		`) as { status: string; reviewedBy: string }[];
		expect(row).toEqual({ status: "declined", reviewedBy: member.id });
	});

	test("reports are refused when intake is off, and from visitors who aren't signed in", async () => {
		await expectCode(
			outsider.client.intake.submit({
				projectId: CLOSED_PROJECT,
				title: "Hello",
				description: "",
			}),
			"FORBIDDEN",
		);
		await expectCode(report(anonymous), "UNAUTHORIZED");

		await owner.client.project.update({ projectId: PROJECT, intake: false });
		try {
			await expectCode(report(outsider.client), "FORBIDDEN");
		} finally {
			await owner.client.project.update({ projectId: PROJECT, intake: true });
		}
	});

	test("only people who can change work items see and review the queue", async () => {
		const { id } = await report(guest.client, "Guest-only peek");
		await expectCode(
			guest.client.intake.find({ projectId: PROJECT }),
			"FORBIDDEN",
		);
		await expectCode(
			outsider.client.intake.find({ projectId: PROJECT }),
			"FORBIDDEN",
		);
		await expectCode(
			anonymous.intake.find({ projectId: PROJECT }),
			"UNAUTHORIZED",
		);
		await expectCode(guest.client.intake.accept({ id }), "FORBIDDEN");
		await expectCode(outsider.client.intake.decline({ id }), "FORBIDDEN");
		await expectCode(anonymous.intake.accept({ id }), "UNAUTHORIZED");
		await expectCode(
			member.client.intake.accept({ id: "missing" }),
			"NOT_FOUND",
		);
	});

	test("a project the reporter can't read hides that it exists", async () => {
		await owner.client.project.update({
			projectId: PROJECT,
			access: "private",
		});
		try {
			await expectCode(report(outsider.client), "NOT_FOUND");
		} finally {
			await owner.client.project.update({
				projectId: PROJECT,
				access: "public",
			});
		}
	});

	test("titles and descriptions are capped", async () => {
		await expectCode(
			outsider.client.intake.submit({
				projectId: PROJECT,
				title: "x".repeat(121),
				description: "",
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			outsider.client.intake.submit({
				projectId: PROJECT,
				title: "Long",
				description: "x".repeat(5_001),
			}),
			"BAD_REQUEST",
		);
	});

	test("one person may only send a few reports an hour", async () => {
		const reporter = await createUser("busy", "198.51.100.50");
		for (let i = 0; i < 5; i += 1) {
			await report(reporter.client, `Report ${i}`);
		}
		await expectCode(report(reporter.client), "TOO_MANY_REQUESTS");
	});

	test("one address may only send a few more, across accounts", async () => {
		const ip = "198.51.100.60";
		let sent = 0;
		for (let account = 0; account < 4; account += 1) {
			const reporter = await createUser(`shared-${account}`, ip);
			for (let i = 0; i < 5; i += 1) {
				await report(reporter.client, `Shared ${account}-${i}`);
				sent += 1;
			}
		}
		expect(sent).toBe(20);
		const late = await createUser("late", ip);
		await expectCode(report(late.client), "TOO_MANY_REQUESTS");
	});
});
