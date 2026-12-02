import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { handler, router } = await import("../src/router");

const auth = new Auth();
const sql = new DB().sqlite;

let userCounter = 0;
async function createUserSession(label: string) {
	userCounter += 1;
	const email = `session-${label}-${userCounter}@example.test`;
	return auth.signUp(
		email,
		label,
		`session-${label}-${userCounter}`,
		"session-test-password-1",
	);
}

function clientFor(token: string) {
	return createRouterClient(router, {
		context: {
			headers: new Headers({ cookie: `auth_session=${token}` }),
			ip: "198.18.2.1",
		},
	});
}

async function callSignOut(cookieHeader?: string) {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		"x-csrf-token": "orpc",
	};
	if (cookieHeader !== undefined) {
		headers.cookie = cookieHeader;
	}
	const request = new Request("http://localhost/rpc/auth/signOut", {
		method: "POST",
		headers,
		body: JSON.stringify({ json: {} }),
	});
	const { response } = await handler.handle(request, {
		prefix: "/rpc",
		context: { headers: request.headers, ip: "198.18.2.1" },
	});
	if (!response) throw new Error("No procedure matched auth/signOut");
	return response;
}

describe("session lifetime", () => {
	test("rejects a session past the absolute max age even when recently verified", async () => {
		const { session } = await createUserSession("max-age");
		const now = Date.now();
		const overMaxAge = now - auth.authSessionMaxAgeSeconds * 1000 - 1000;
		const recentlyVerified = now - 60 * 1000;

		await sql`UPDATE auth_session SET createdAt = ${overMaxAge}, tokenLastVerifiedAt = ${recentlyVerified} WHERE id = ${session.authSession.id}`;

		expect(
			await auth.validateAuthSessionToken(session.authSessionToken),
		).toBeNull();
		expect(await clientFor(session.authSessionToken).auth.session()).toEqual({
			user: null,
		});
	});

	test("accepts and slides a session under the absolute max age", async () => {
		const { session, user } = await createUserSession("sliding");
		const now = Date.now();
		const withinMaxAge = now - (auth.authSessionMaxAgeSeconds - 60) * 1000;
		const twoHoursAgo = now - 2 * 60 * 60 * 1000;

		await sql`UPDATE auth_session SET createdAt = ${withinMaxAge}, tokenLastVerifiedAt = ${twoHoursAgo} WHERE id = ${session.authSession.id}`;

		const validated = await auth.validateAuthSessionToken(
			session.authSessionToken,
		);
		expect(validated).not.toBeNull();
		expect(validated?.userId).toBe(user.id);
		expect(validated?.tokenLastVerifiedAt).toBeGreaterThan(twoHoursAgo);
	});

	test("rejects an idle session even when under the absolute max age", async () => {
		const { session } = await createUserSession("idle");
		const now = Date.now();
		const overIdle = now - auth.authSessionExpiresInSeconds * 1000 - 1000;

		await sql`UPDATE auth_session SET createdAt = ${overIdle}, tokenLastVerifiedAt = ${overIdle} WHERE id = ${session.authSession.id}`;

		expect(
			await auth.validateAuthSessionToken(session.authSessionToken),
		).toBeNull();
	});
});

describe("signOut secret verification", () => {
	test("deletes nothing when the session secret is wrong or malformed", async () => {
		const { session, user } = await createUserSession("wrong-secret");
		const sessionId = session.authSession.id;
		const wrongSecret = new Uint8Array(32).fill(7).toBase64();

		for (const badToken of [
			`${sessionId}.${wrongSecret}`,
			`${sessionId}.not!valid!base64`,
			`${sessionId}.`,
			sessionId,
		]) {
			const response = await callSignOut(`auth_session=${badToken}`);
			expect(response.status).toBe(200);

			const rows =
				await sql`SELECT id FROM auth_session WHERE id = ${sessionId}`;
			expect(rows).toHaveLength(1);
			expect(
				(await clientFor(session.authSessionToken).auth.session()).user?.id,
			).toBe(user.id);
		}
	});

	test("deletes the session when the real token is provided", async () => {
		const { session } = await createUserSession("valid-signout");
		const sessionId = session.authSession.id;

		const response = await callSignOut(
			`auth_session=${session.authSessionToken}`,
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("set-cookie")).toContain("auth_session=;");

		const rows = await sql`SELECT id FROM auth_session WHERE id = ${sessionId}`;
		expect(rows).toHaveLength(0);
		expect(
			await auth.validateAuthSessionToken(session.authSessionToken),
		).toBeNull();
	});
});
