import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth, totpCode, totpStep } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();
const PASSWORD = "a-two-factor-password-1";

let ipCounter = 0;
const nextIp = () => {
	ipCounter += 1;
	return `198.18.7.${ipCounter}`;
};

function clientFor(
	options: { token?: string; bearer?: string; resHeaders?: Headers } = {},
) {
	const headers = new Headers();
	if (options.token) headers.set("cookie", `auth_session=${options.token}`);
	if (options.bearer) headers.set("authorization", `Bearer ${options.bearer}`);
	return createRouterClient(router, {
		context: { headers, ip: nextIp(), resHeaders: options.resHeaders },
	});
}

const sessionCookie = (resHeaders: Headers) =>
	resHeaders
		.getSetCookie()
		.find((cookie) => cookie.startsWith("auth_session="))
		?.split(";")[0]
		?.slice("auth_session=".length);

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser() {
	userCount += 1;
	const email = `tf-${userCount}@example.test`;
	const { session, user } = await auth.signUp(
		email,
		`TF ${userCount}`,
		`tf-${userCount}`,
		PASSWORD,
	);
	const token = session.authSessionToken;
	return { id: user.id, email, token, client: clientFor({ token }) };
}

// Turns two-factor on with the current code, so sign-in needs a later one.
async function createUserWithTwoFactor() {
	const user = await createUser();
	const { secret } = await user.client.auth.twoFactor.startSetup({
		password: PASSWORD,
	});
	const { recoveryCodes } = await user.client.auth.twoFactor.enable({
		code: totpCode(secret, totpStep()),
	});
	return { ...user, secret, recoveryCodes };
}

async function startSignIn(email: string) {
	const result = await clientFor().auth.signIn({ email, password: PASSWORD });
	if (!result.twoFactorRequired) throw new Error("Expected a code to be asked");
	return result.challenge;
}

async function finishSignIn(challenge: string, code: string) {
	const resHeaders = new Headers();
	const result = await clientFor({ resHeaders }).auth.verifySignInCode({
		challenge,
		code,
	});
	return { result, token: sessionCookie(resHeaders) };
}

const sessionCount = async (userId: string) => {
	const [row] = (await sql`
		SELECT COUNT(*) AS count FROM auth_session WHERE userId = ${userId}
	`) as { count: number }[];
	return row?.count ?? 0;
};

let admin: Awaited<ReturnType<typeof createUser>>;

beforeAll(async () => {
	admin = await createUser();
	await sql`UPDATE auth_user SET role = 'admin' WHERE id = ${admin.id}`;
});

describe("sign-in with two-factor on", () => {
	test("the password alone gets no session", async () => {
		const user = await createUserWithTwoFactor();
		const before = await sessionCount(user.id);

		const resHeaders = new Headers();
		const result = await clientFor({ resHeaders }).auth.signIn({
			email: user.email,
			password: PASSWORD,
		});

		expect(result.twoFactorRequired).toBe(true);
		expect(result).not.toHaveProperty("user");
		expect(sessionCookie(resHeaders)).toBeUndefined();
		expect(await sessionCount(user.id)).toBe(before);
		expect(await auth.signIn(user.email, PASSWORD)).toMatchObject({
			twoFactorRequired: true,
		});
		expect(await auth.signIn(user.email, PASSWORD)).not.toHaveProperty(
			"session",
		);
	});

	test("a valid code gets a working session, and can't be used again", async () => {
		const user = await createUserWithTwoFactor();
		const code = totpCode(user.secret, totpStep() + 1);

		const { result, token } = await finishSignIn(
			await startSignIn(user.email),
			code,
		);
		expect(result.user.id).toBe(user.id);
		expect(token).toBeDefined();
		const me = await clientFor({ token }).auth.me();
		expect(me.user.id).toBe(user.id);

		const again = await startSignIn(user.email);
		await expectCode(finishSignIn(again, code), "BAD_REQUEST");
	});

	test("the code that turned it on doesn't sign anyone in", async () => {
		const user = await createUser();
		const { secret } = await user.client.auth.twoFactor.startSetup({
			password: PASSWORD,
		});
		const code = totpCode(secret, totpStep());
		await user.client.auth.twoFactor.enable({ code });

		await expectCode(
			finishSignIn(await startSignIn(user.email), code),
			"BAD_REQUEST",
		);
	});

	test("a recovery code works once", async () => {
		const user = await createUserWithTwoFactor();
		const [code] = user.recoveryCodes;
		if (!code) throw new Error("Expected recovery codes");

		const { token } = await finishSignIn(
			await startSignIn(user.email),
			code.toUpperCase(),
		);
		expect(token).toBeDefined();
		expect(await user.client.auth.twoFactor.status()).toEqual({
			enabled: true,
			recoveryCodesLeft: 9,
		});

		await expectCode(
			finishSignIn(await startSignIn(user.email), code),
			"BAD_REQUEST",
		);
	});

	test("a challenge is used up by a sign-in", async () => {
		const user = await createUserWithTwoFactor();
		const [first, second] = user.recoveryCodes;
		if (!first || !second) throw new Error("Expected recovery codes");
		const challenge = await startSignIn(user.email);

		await finishSignIn(challenge, first);
		await expectCode(finishSignIn(challenge, second), "UNAUTHORIZED");
	});

	test("a challenge allows five wrong codes, then has to start over", async () => {
		const user = await createUserWithTwoFactor();
		const challenge = await startSignIn(user.email);

		for (let i = 0; i < 5; i += 1) {
			await expectCode(finishSignIn(challenge, "000000"), "BAD_REQUEST");
		}
		const [recovery] = user.recoveryCodes;
		if (!recovery) throw new Error("Expected recovery codes");
		await expectCode(finishSignIn(challenge, recovery), "UNAUTHORIZED");
	});

	test("new challenges don't buy more than ten guesses in fifteen minutes", async () => {
		const user = await createUserWithTwoFactor();
		for (let i = 0; i < 2; i += 1) {
			const challenge = await startSignIn(user.email);
			for (let j = 0; j < 5; j += 1) {
				await expectCode(finishSignIn(challenge, "000000"), "BAD_REQUEST");
			}
		}

		const [recovery] = user.recoveryCodes;
		if (!recovery) throw new Error("Expected recovery codes");
		await expectCode(
			finishSignIn(await startSignIn(user.email), recovery),
			"TOO_MANY_REQUESTS",
		);
	});

	test("a made-up challenge is refused", async () => {
		await expectCode(finishSignIn("not-a-challenge", "123456"), "UNAUTHORIZED");
	});

	test("API tokens keep working", async () => {
		const user = await createUserWithTwoFactor();
		const { token } = await user.client.apiTokens.create({
			name: "agent",
			expiresInDays: null,
		});

		const me = await clientFor({ bearer: token }).auth.me();
		expect(me.user.id).toBe(user.id);
	});
});

describe("turning two-factor on and off", () => {
	test("sign-in needs no code until setup is confirmed", async () => {
		const user = await createUser();
		await user.client.auth.twoFactor.startSetup({ password: PASSWORD });

		const result = await clientFor().auth.signIn({
			email: user.email,
			password: PASSWORD,
		});
		expect(result.twoFactorRequired).toBe(false);
		expect(await user.client.auth.twoFactor.status()).toEqual({
			enabled: false,
			recoveryCodesLeft: 0,
		});
	});

	test("setup needs the password, and a right code to finish", async () => {
		const user = await createUser();
		await expectCode(
			user.client.auth.twoFactor.startSetup({ password: "wrong-password" }),
			"BAD_REQUEST",
		);

		const { secret, uri } = await user.client.auth.twoFactor.startSetup({
			password: PASSWORD,
		});
		expect(uri).toContain(`secret=${secret}`);
		const wrong = totpCode(secret, totpStep() + 5);
		await expectCode(
			user.client.auth.twoFactor.enable({ code: wrong }),
			"BAD_REQUEST",
		);

		const { recoveryCodes } = await user.client.auth.twoFactor.enable({
			code: totpCode(secret, totpStep()),
		});
		expect(recoveryCodes).toHaveLength(10);
		expect(new Set(recoveryCodes).size).toBe(10);
		expect(await user.client.auth.twoFactor.status()).toEqual({
			enabled: true,
			recoveryCodesLeft: 10,
		});
	});

	test("once on, the secret can't be fetched again", async () => {
		const user = await createUserWithTwoFactor();
		await expectCode(
			user.client.auth.twoFactor.startSetup({ password: PASSWORD }),
			"CONFLICT",
		);
		expect(
			JSON.stringify(await user.client.auth.twoFactor.status()),
		).not.toContain(user.secret);
	});

	test("turning it on signs out other devices, not this one", async () => {
		const user = await createUser();
		const other = await auth.createAuthSession(user.id);
		const { secret } = await user.client.auth.twoFactor.startSetup({
			password: PASSWORD,
		});
		await user.client.auth.twoFactor.enable({
			code: totpCode(secret, totpStep()),
		});

		await expectCode(
			clientFor({ token: other.authSessionToken }).auth.me(),
			"UNAUTHORIZED",
		);
		expect((await user.client.auth.me()).user.id).toBe(user.id);
	});

	test("turning it off needs the password and a code", async () => {
		const user = await createUserWithTwoFactor();
		const [recovery] = user.recoveryCodes;
		if (!recovery) throw new Error("Expected recovery codes");

		await expectCode(
			user.client.auth.twoFactor.disable({
				password: "wrong-password",
				code: recovery,
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			user.client.auth.twoFactor.disable({
				password: PASSWORD,
				code: "zzzzz-zzzzz",
			}),
			"BAD_REQUEST",
		);
		await user.client.auth.twoFactor.disable({
			password: PASSWORD,
			code: recovery,
		});

		const result = await clientFor().auth.signIn({
			email: user.email,
			password: PASSWORD,
		});
		expect(result.twoFactorRequired).toBe(false);
	});

	test("new recovery codes replace the old ones", async () => {
		const user = await createUserWithTwoFactor();
		const [old, spent] = user.recoveryCodes;
		if (!old || !spent) throw new Error("Expected recovery codes");

		const { recoveryCodes } =
			await user.client.auth.twoFactor.regenerateRecoveryCodes({
				code: spent,
			});
		expect(recoveryCodes).toHaveLength(10);
		await expectCode(
			finishSignIn(await startSignIn(user.email), old),
			"BAD_REQUEST",
		);
	});
});

describe("instance admins", () => {
	test("can reset someone's two-factor, so the password signs them in", async () => {
		const user = await createUserWithTwoFactor();
		const users = await admin.client.instance.users();
		expect(users.find((u) => u.id === user.id)?.twoFactorEnabled).toBe(1);

		await admin.client.instance.resetTwoFactor({ userId: user.id });

		const result = await clientFor().auth.signIn({
			email: user.email,
			password: PASSWORD,
		});
		expect(result.twoFactorRequired).toBe(false);
		expect(await user.client.auth.twoFactor.status()).toEqual({
			enabled: false,
			recoveryCodesLeft: 0,
		});
	});

	test("are the only ones who can", async () => {
		const user = await createUserWithTwoFactor();
		const other = await createUser();
		await expectCode(
			other.client.instance.resetTwoFactor({ userId: user.id }),
			"FORBIDDEN",
		);
		expect(await auth.hasTwoFactor(user.id)).toBe(true);
	});
});
