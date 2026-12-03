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
const FIREFOX =
	"Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const SAFARI =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

function clientFor(cookie: string, userAgent = FIREFOX) {
	const headers = new Headers({ cookie, "user-agent": userAgent });
	return createRouterClient(router, {
		context: { headers, resHeaders: new Headers(), ip: "198.51.100.40" },
	});
}

let userCount = 0;
async function createUser() {
	userCount += 1;
	const name = `sessions-${userCount}`;
	const { session } = await auth.signUp(
		`${name}@example.test`,
		name,
		name,
		PASSWORD,
	);
	// Each test signs in the browsers it needs, so drop the one sign-up made.
	await auth.invalidateAuthSession(session.authSession.id);
	return `${name}@example.test`;
}

// Signs in through the API, the way a browser does, so the user agent is recorded.
async function signIn(email: string, userAgent: string) {
	const resHeaders = new Headers();
	const client = createRouterClient(router, {
		context: {
			headers: new Headers({ "user-agent": userAgent }),
			resHeaders,
			ip: "198.51.100.41",
		},
	});
	await client.auth.signIn({ email, password: PASSWORD });
	const token = /auth_session=([^;]+)/.exec(
		resHeaders.get("set-cookie") ?? "",
	)?.[1];
	if (!token) throw new Error("Expected a session cookie");
	return { id: token.split(".")[0] ?? "", cookie: `auth_session=${token}` };
}

test("lists the user's own sessions with their browser, marking this one", async () => {
	const email = await createUser();
	const laptop = await signIn(email, FIREFOX);
	const phone = await signIn(email, SAFARI);
	const someoneElse = await signIn(await createUser(), FIREFOX);

	const sessions = await clientFor(laptop.cookie).auth.sessions.list();
	const ids = sessions.map((s) => s.id);
	expect(ids).toContain(laptop.id);
	expect(ids).toContain(phone.id);
	expect(ids).not.toContain(someoneElse.id);

	const current = sessions.filter((s) => s.current);
	expect(current.map((s) => s.id)).toEqual([laptop.id]);
	expect(sessions.find((s) => s.id === phone.id)?.userAgent).toBe(SAFARI);
	// The secret hash never leaves the server.
	expect(Object.keys(sessions[0] ?? {}).sort()).toEqual([
		"createdAt",
		"current",
		"id",
		"lastActiveAt",
		"userAgent",
	]);
});

test("leaves out sessions that have expired", async () => {
	const email = await createUser();
	const laptop = await signIn(email, FIREFOX);
	const stale = await signIn(email, SAFARI);
	await sql`UPDATE auth_session SET tokenLastVerifiedAt = 0 WHERE id = ${stale.id}`;

	const ids = (await clientFor(laptop.cookie).auth.sessions.list()).map(
		(s) => s.id,
	);
	expect(ids).toEqual([laptop.id]);
});

test("revoking another session signs that browser out", async () => {
	const email = await createUser();
	const laptop = await signIn(email, FIREFOX);
	const phone = await signIn(email, SAFARI);

	await clientFor(laptop.cookie).auth.sessions.revoke({ id: phone.id });

	await expect(clientFor(phone.cookie, SAFARI).auth.me()).rejects.toThrow();
	expect(
		(await clientFor(laptop.cookie).auth.sessions.list()).map((s) => s.id),
	).toEqual([laptop.id]);
});

test("can't revoke someone else's session or this one", async () => {
	const email = await createUser();
	const laptop = await signIn(email, FIREFOX);
	const other = await signIn(await createUser(), SAFARI);
	const client = clientFor(laptop.cookie);

	await expect(client.auth.sessions.revoke({ id: other.id })).rejects.toThrow(
		expect.objectContaining({ code: "NOT_FOUND" }),
	);
	await expect(client.auth.sessions.revoke({ id: laptop.id })).rejects.toThrow(
		expect.objectContaining({ code: "BAD_REQUEST" }),
	);
	const left =
		await sql`SELECT id FROM auth_session WHERE id IN (${other.id}, ${laptop.id})`;
	expect(left.length).toBe(2);
});

test("signing out all others keeps only this session", async () => {
	const email = await createUser();
	const laptop = await signIn(email, FIREFOX);
	const phone = await signIn(email, SAFARI);
	const tablet = await signIn(email, SAFARI);
	const other = await signIn(await createUser(), SAFARI);

	const { revoked } = await clientFor(
		laptop.cookie,
	).auth.sessions.revokeOthers();

	expect(revoked).toBe(2);
	expect(
		(await clientFor(laptop.cookie).auth.sessions.list()).map((s) => s.id),
	).toEqual([laptop.id]);
	for (const gone of [phone, tablet]) {
		await expect(clientFor(gone.cookie).auth.me()).rejects.toThrow();
	}
	await expect(clientFor(other.cookie).auth.me()).resolves.toBeDefined();
});

test("needs a browser session, not an API token", async () => {
	const client = createRouterClient(router, {
		context: {
			headers: new Headers({ authorization: "Bearer smelp_nope" }),
			resHeaders: new Headers(),
			ip: "198.51.100.42",
		},
	});
	await expect(client.auth.sessions.list()).rejects.toThrow(
		expect.objectContaining({ code: "UNAUTHORIZED" }),
	);
});
