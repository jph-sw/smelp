import { beforeEach, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const PASSWORD = "correct-horse-battery";

let ipCounter = 0;
function clientFor(token?: string) {
	ipCounter += 1;
	return createRouterClient(router, {
		context: {
			headers: new Headers(
				token ? { cookie: `auth_session=${token}` } : undefined,
			),
			ip: `192.0.2.${ipCounter}`,
			resHeaders: new Headers(),
		},
	});
}

// Signs up through the route, and reads the session cookie it sets.
async function signUp(name: string, inviteToken?: string) {
	const resHeaders = new Headers();
	ipCounter += 1;
	const anonymous = createRouterClient(router, {
		context: {
			headers: new Headers(),
			ip: `192.0.2.${ipCounter}`,
			resHeaders,
		},
	});
	const { user } = await anonymous.auth.signUp({
		email: `${name}@example.test`,
		fullName: name,
		displayName: name,
		password: PASSWORD,
		inviteToken,
	});
	const token = resHeaders
		.get("set-cookie")
		?.match(/auth_session=([^;]+)/)?.[1];
	if (!token) throw new Error("Expected a session cookie");
	return { id: user.id, client: clientFor(decodeURIComponent(token)) };
}

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

const roleOf = async (id: string) =>
	(
		(await sql`SELECT role FROM auth_user WHERE id = ${id}`)[0] as {
			role: string;
		}
	).role;

const WORKSPACE = "invite_tests";
let installed: Awaited<ReturnType<typeof signUp>> | undefined;

// Other test files share this database, and the first-run tests need a fresh install.
async function freshInstall() {
	installed = undefined;
	await sql`DELETE FROM auth_space_invite`;
	await sql`DELETE FROM auth_space`;
	await sql`DELETE FROM auth_user`;
	await sql`UPDATE instance_setting SET value = 'false' WHERE key = 'signupOpen'`;
}

// The first account on a fresh install, with the invite tests' workspace.
async function installedAdmin() {
	if (installed) return installed;
	await freshInstall();
	const first = await signUp("first-admin");
	await first.client.workspace.create({ name: "Invite tests" });
	installed = first;
	return first;
}

const newInvite = async (role: "guest" | "member" | "admin" = "member") =>
	(await installedAdmin()).client.workspaceInvites.create({
		workspaceId: WORKSPACE,
		role,
	});

describe("first run", () => {
	beforeEach(freshInstall);

	test("a fresh install reports that it needs setup", async () => {
		expect(await clientFor().instance.status()).toEqual({
			needsSetup: true,
			signupOpen: false,
			publicAccess: false,
			emailEnabled: false,
			secureCookies: false,
		});
	});

	test("of two first sign-ups at once, one becomes admin and the other is refused", async () => {
		const results = await Promise.allSettled([
			signUp("first-a"),
			signUp("first-b"),
		]);
		const won = results.flatMap((r) => (r.status === "fulfilled" ? [r] : []));
		const lost = results.flatMap((r) => (r.status === "rejected" ? [r] : []));

		expect(won).toHaveLength(1);
		expect(lost[0]?.reason).toMatchObject({ code: "FORBIDDEN" });
		const users: unknown[] = await sql`SELECT role FROM auth_user`;
		expect(users).toEqual([{ role: "admin" }]);

		const first = won[0]?.value as Awaited<ReturnType<typeof signUp>>;
		expect(await roleOf(first.id)).toBe("admin");
		expect((await clientFor().instance.status()).needsSetup).toBe(false);
	});

	test("sign-up is then closed", async () => {
		await signUp("first");
		await expectCode(signUp("too-late"), "FORBIDDEN");
	});
});

describe("sign-up policy", () => {
	let admin: Awaited<ReturnType<typeof signUp>>;
	beforeEach(async () => {
		admin = await installedAdmin();
	});

	test("only instance admins can change it, list users or see the version", async () => {
		const invite = await newInvite();
		const user = await signUp("regular", invite.token);

		await expectCode(
			user.client.instance.update({ signupOpen: true }),
			"FORBIDDEN",
		);
		await expectCode(user.client.instance.users(), "FORBIDDEN");
		await expectCode(
			clientFor().instance.update({ signupOpen: true }),
			"UNAUTHORIZED",
		);
		await expectCode(clientFor().instance.users(), "UNAUTHORIZED");
		expect(await roleOf(user.id)).toBe("user");

		await expectCode(user.client.instance.version(), "FORBIDDEN");
		await expectCode(clientFor().instance.version(), "UNAUTHORIZED");
		const { version } = await admin.client.instance.version();
		expect(version).toBe(
			(await Bun.file("package.json").json()).version as string,
		);
		expect(version).toMatch(/^\d+\.\d+\.\d+$/);
	});

	test("an admin can open it, and later accounts aren't admins", async () => {
		await admin.client.instance.update({ signupOpen: true });
		const user = await signUp("open-door");
		expect(await roleOf(user.id)).toBe("user");

		await admin.client.instance.update({ signupOpen: false });
		await expectCode(signUp("closed-again"), "FORBIDDEN");
	});

	test("the user list never includes password data", async () => {
		const users = await admin.client.instance.users();
		expect(users.length).toBeGreaterThan(0);
		expect(Object.keys(users[0] ?? {}).sort()).toEqual([
			"createdAt",
			"displayName",
			"email",
			"emailVerified",
			"fullName",
			"id",
			"image",
			"role",
			"twoFactorEnabled",
		]);
	});
});

describe("invite links", () => {
	let admin: Awaited<ReturnType<typeof signUp>>;
	beforeEach(async () => {
		admin = await installedAdmin();
	});

	test("anyone with the link can see what it's for, and nothing more", async () => {
		const { token } = await newInvite("guest");
		expect(await clientFor().workspaceInvites.preview({ token })).toEqual({
			workspaceName: "Invite tests",
			role: "guest",
		});
	});

	test("a made-up token shows nothing", () =>
		expectCode(
			clientFor().workspaceInvites.preview({ token: "made-up" }),
			"NOT_FOUND",
		));

	test("only the token's hash is stored", async () => {
		const { id, token } = await newInvite();
		const row = (
			await sql`SELECT tokenHash FROM auth_space_invite WHERE id = ${id}`
		)[0] as { tokenHash: string };
		expect(row.tokenHash).not.toContain(token);
		expect(row.tokenHash).toHaveLength(64);
	});

	test("the list doesn't expose tokens or hashes", async () => {
		await newInvite();
		const invites = await admin.client.workspaceInvites.find({
			workspaceId: WORKSPACE,
		});
		expect(JSON.stringify(invites)).not.toContain("tokenHash");
		expect(Object.keys(invites[0] ?? {}).sort()).toEqual([
			"createdAt",
			"email",
			"expiresAt",
			"id",
			"role",
		]);
	});

	test("a link lets someone sign up and join with its role", async () => {
		const { token } = await newInvite("guest");
		const user = await signUp("joiner", token);

		const members = await admin.client.workspaceMembers.find({
			workspaceId: WORKSPACE,
		});
		expect(members.find((member) => member.userId === user.id)?.role).toBe(
			"guest",
		);
	});

	test("a link works only once", async () => {
		const { token } = await newInvite();
		const first = await signUp("once-a", token);

		await expectCode(signUp("once-b", token), "FORBIDDEN");
		await expectCode(
			first.client.workspaceInvites.accept({ token }),
			"NOT_FOUND",
		);
		expect(
			(await sql`SELECT 1 FROM auth_user WHERE email = 'once-b@example.test'`)
				.length,
		).toBe(0);
	});

	test("signing up at the same time with one link makes one account", async () => {
		const { token } = await newInvite();

		const results = await Promise.allSettled([
			signUp("race-a", token),
			signUp("race-b", token),
		]);

		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(
			(
				await sql`SELECT 1 FROM auth_user WHERE email IN ('race-a@example.test', 'race-b@example.test')`
			).length,
		).toBe(1);
	});

	test("accepting at the same time only succeeds once", async () => {
		const { token } = await newInvite();
		const a = await signUp("accept-race-a", (await newInvite()).token);
		const b = await signUp("accept-race-b", (await newInvite()).token);
		await sql`DELETE FROM auth_space_member WHERE userId IN (${a.id}, ${b.id})`;

		const results = await Promise.allSettled([
			a.client.workspaceInvites.accept({ token }),
			b.client.workspaceInvites.accept({ token }),
		]);

		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	});

	test("a link for one address doesn't let anyone else in", async () => {
		const forSomeoneElse = await admin.client.workspaceInvites.create({
			workspaceId: WORKSPACE,
			email: "intended@example.test",
			role: "member",
		});
		await expectCode(signUp("not-intended", forSomeoneElse.token), "FORBIDDEN");

		const member = await signUp("bystander", (await newInvite()).token);
		await sql`DELETE FROM auth_space_member WHERE userId = ${member.id}`;
		await expectCode(
			member.client.workspaceInvites.accept({ token: forSomeoneElse.token }),
			"FORBIDDEN",
		);

		const intended = await signUp("intended", forSomeoneElse.token);
		const members = await admin.client.workspaceMembers.find({
			workspaceId: WORKSPACE,
		});
		expect(members.some((m) => m.userId === intended.id)).toBe(true);
	});

	test("expired and revoked links stop working", async () => {
		const expired = await newInvite();
		await sql`UPDATE auth_space_invite SET expiresAt = 1 WHERE id = ${expired.id}`;
		await expectCode(signUp("late", expired.token), "FORBIDDEN");
		await expectCode(
			clientFor().workspaceInvites.preview({ token: expired.token }),
			"NOT_FOUND",
		);

		const revoked = await newInvite();
		await admin.client.workspaceInvites.cancel({ inviteId: revoked.id });
		await expectCode(signUp("revoked", revoked.token), "FORBIDDEN");
	});

	test("an invite from before links can't be accepted", async () => {
		const legacyId = crypto.randomUUID();
		await sql`
			INSERT INTO auth_space_invite
				(id, spaceId, email, role, invitedByUserId, createdAt, acceptedAt, tokenHash, expiresAt)
			VALUES
				(${legacyId}, ${WORKSPACE}, 'old@example.test', 'admin', ${admin.id}, 1, NULL, NULL, 0)
		`;
		const invites = await admin.client.workspaceInvites.find({
			workspaceId: WORKSPACE,
		});
		expect(invites.map((invite) => invite.id)).not.toContain(legacyId);
	});

	test("an existing member can't use up a link", async () => {
		const { token } = await newInvite();
		await expectCode(
			admin.client.workspaceInvites.accept({ token }),
			"CONFLICT",
		);
		expect(
			(await clientFor().workspaceInvites.preview({ token })).workspaceName,
		).toBe("Invite tests");
	});

	test("only workspace admins can create or list links", async () => {
		const { token } = await newInvite("member");
		const member = await signUp("plain-member", token);

		await expectCode(
			member.client.workspaceInvites.create({
				workspaceId: WORKSPACE,
				role: "admin",
			}),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.workspaceInvites.find({ workspaceId: WORKSPACE }),
			"FORBIDDEN",
		);
	});

	test("a workspace can't take a name that clashes with the invite route", async () => {
		await expectCode(
			admin.client.workspace.create({ name: "Invite" }),
			"BAD_REQUEST",
		);
	});
});
