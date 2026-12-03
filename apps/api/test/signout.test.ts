import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const PASSWORD = "correct-horse-battery";

function clientFor(cookie?: string) {
	const headers = new Headers(cookie ? { cookie } : {});
	const resHeaders = new Headers();
	return {
		resHeaders,
		client: createRouterClient(router, {
			context: { headers, resHeaders, ip: "198.51.100.13" },
		}),
	};
}

let userCount = 0;
async function createUser() {
	userCount += 1;
	const name = `signout-${userCount}`;
	const { user } = await auth.signUp(
		`${name}@example.test`,
		name,
		name,
		PASSWORD,
	);
	return { id: user.id, email: `${name}@example.test` };
}

async function signIn(email: string) {
	const result = await auth.signIn(email, PASSWORD);
	if (!result || result.twoFactorRequired) {
		throw new Error("Expected the sign-in to succeed");
	}
	const { authSession, authSessionToken } = result.session;
	return { id: authSession.id, cookie: `auth_session=${authSessionToken}` };
}

async function sessionExists(id: string) {
	const rows = await sql`SELECT 1 FROM auth_session WHERE id = ${id}`;
	return rows.length > 0;
}

function expectCookieCleared(resHeaders: Headers) {
	const cookie = resHeaders.get("set-cookie") ?? "";
	expect(cookie).toContain("auth_session=;");
	expect(cookie).toContain("Max-Age=0");
	expect(cookie).toContain("Path=/");
}

test("signing out ends the session and clears its cookie", async () => {
	const user = await createUser();
	const session = await signIn(user.email);
	const { client, resHeaders } = clientFor(session.cookie);

	expect((await client.auth.me()).user.id).toBe(user.id);
	expect(await client.auth.signOut()).toEqual({ success: true });

	expect(await sessionExists(session.id)).toBe(false);
	expectCookieCleared(resHeaders);
	await expect(clientFor(session.cookie).client.auth.me()).rejects.toThrow(
		"Not signed in",
	);
});

test("signing out leaves the user's other sessions signed in", async () => {
	const user = await createUser();
	const laptop = await signIn(user.email);
	const phone = await signIn(user.email);

	await clientFor(laptop.cookie).client.auth.signOut();

	expect(await sessionExists(laptop.id)).toBe(false);
	expect(await sessionExists(phone.id)).toBe(true);
	expect((await clientFor(phone.cookie).client.auth.me()).user.id).toBe(
		user.id,
	);
});

test("signing out leaves other users' sessions alone", async () => {
	const me = await createUser();
	const other = await createUser();
	const mine = await signIn(me.email);
	const theirs = await signIn(other.email);

	await clientFor(mine.cookie).client.auth.signOut();

	expect(await sessionExists(theirs.id)).toBe(true);
});

test("signing out without a session still clears the cookie", async () => {
	const { client, resHeaders } = clientFor();

	expect(await client.auth.signOut()).toEqual({ success: true });
	expectCookieCleared(resHeaders);
});

test("signing out with an unknown or malformed token succeeds", async () => {
	for (const cookie of [
		"auth_session=nosuchsession.c2VjcmV0",
		"auth_session=garbage",
	]) {
		const { client, resHeaders } = clientFor(cookie);
		expect(await client.auth.signOut()).toEqual({ success: true });
		expectCookieCleared(resHeaders);
	}
});

test("signing out twice with the same cookie succeeds both times", async () => {
	const user = await createUser();
	const session = await signIn(user.email);

	expect(await clientFor(session.cookie).client.auth.signOut()).toEqual({
		success: true,
	});
	expect(await clientFor(session.cookie).client.auth.signOut()).toEqual({
		success: true,
	});
	expect(await sessionExists(session.id)).toBe(false);
});
