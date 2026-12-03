import { describe, expect, test } from "bun:test";
import {
	createHash,
	generateKeyPairSync,
	type KeyObject,
	sign,
} from "node:crypto";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth, totpCode, totpStep } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();
const PASSWORD = "a-passkey-password-1";
const HOST = "localhost:3000";
const ORIGIN = `http://${HOST}`;

let ipCounter = 0;
const nextIp = () => {
	ipCounter += 1;
	return `198.18.9.${ipCounter}`;
};

function clientFor(
	options: { token?: string; resHeaders?: Headers; origin?: string } = {},
) {
	const headers = new Headers({ host: HOST, origin: options.origin ?? ORIGIN });
	if (options.token) headers.set("cookie", `auth_session=${options.token}`);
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
	const email = `pk-${userCount}@example.test`;
	const { session, user } = await auth.signUp(
		email,
		`PK ${userCount}`,
		`pk-${userCount}`,
		PASSWORD,
	);
	const token = session.authSessionToken;
	return { id: user.id, email, token, client: clientFor({ token }) };
}

// Just enough CBOR for attestation objects and COSE keys.
function cbor(value: unknown): Uint8Array {
	const head = (major: number, n: number) => {
		if (n < 24) return Buffer.from([(major << 5) | n]);
		if (n < 256) return Buffer.from([(major << 5) | 24, n]);
		const b = Buffer.alloc(3);
		b[0] = (major << 5) | 25;
		b.writeUInt16BE(n, 1);
		return b;
	};
	if (typeof value === "number") {
		return value >= 0 ? head(0, value) : head(1, -1 - value);
	}
	if (typeof value === "string") {
		const bytes = Buffer.from(value, "utf8");
		return Buffer.concat([head(3, bytes.length), bytes]);
	}
	if (value instanceof Uint8Array) {
		return Buffer.concat([head(2, value.length), value]);
	}
	if (value instanceof Map) {
		const parts: Uint8Array[] = [head(5, value.size)];
		for (const [k, v] of value) parts.push(cbor(k), cbor(v));
		return Buffer.concat(parts);
	}
	throw new Error("unsupported");
}

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const sha256 = (data: Uint8Array | string) =>
	createHash("sha256").update(data).digest();

/** A software passkey: an ES256 key pair that answers like a platform authenticator. */
class SoftPasskey {
	id = crypto.getRandomValues(new Uint8Array(16));
	counter = 0;
	private privateKey: KeyObject;
	private publicKey: KeyObject;

	constructor(
		private rpId = "localhost",
		public userVerified = true,
	) {
		const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
		this.privateKey = pair.privateKey;
		this.publicKey = pair.publicKey;
	}

	private flags(attested: boolean) {
		return 0x01 | (this.userVerified ? 0x04 : 0) | (attested ? 0x40 : 0);
	}

	private counterBytes() {
		const b = Buffer.alloc(4);
		b.writeUInt32BE(this.counter);
		return b;
	}

	register(challenge: string, origin = ORIGIN) {
		const jwk = this.publicKey.export({ format: "jwk" });
		const cose = cbor(
			new Map<number, unknown>([
				[1, 2],
				[3, -7],
				[-1, 1],
				[-2, Buffer.from(jwk.x as string, "base64url")],
				[-3, Buffer.from(jwk.y as string, "base64url")],
			]),
		);
		const idLength = Buffer.alloc(2);
		idLength.writeUInt16BE(this.id.length);
		const authData = Buffer.concat([
			sha256(this.rpId),
			Buffer.from([this.flags(true)]),
			this.counterBytes(),
			Buffer.alloc(16),
			idLength,
			this.id,
			cose,
		]);
		const clientDataJSON = Buffer.from(
			JSON.stringify({ type: "webauthn.create", challenge, origin }),
		);
		return {
			id: b64url(this.id),
			rawId: b64url(this.id),
			type: "public-key" as const,
			response: {
				clientDataJSON: b64url(clientDataJSON),
				attestationObject: b64url(
					cbor(
						new Map<string, unknown>([
							["fmt", "none"],
							["attStmt", new Map()],
							["authData", authData],
						]),
					),
				),
				transports: ["internal"],
			},
			clientExtensionResults: {},
		};
	}

	assert(challenge: string, userId: string, origin = ORIGIN) {
		const authData = Buffer.concat([
			sha256(this.rpId),
			Buffer.from([this.flags(false)]),
			this.counterBytes(),
		]);
		const clientDataJSON = Buffer.from(
			JSON.stringify({ type: "webauthn.get", challenge, origin }),
		);
		const signature = sign(
			"sha256",
			Buffer.concat([authData, sha256(clientDataJSON)]),
			this.privateKey,
		);
		return {
			id: b64url(this.id),
			rawId: b64url(this.id),
			type: "public-key" as const,
			response: {
				clientDataJSON: b64url(clientDataJSON),
				authenticatorData: b64url(authData),
				signature: b64url(signature),
				userHandle: b64url(new TextEncoder().encode(userId)),
			},
			clientExtensionResults: {},
		};
	}
}

async function addPasskey(
	user: Awaited<ReturnType<typeof createUser>>,
	passkey = new SoftPasskey(),
	name = "Laptop",
) {
	const { challengeId, options } =
		await user.client.auth.passkeys.startRegistration();
	await user.client.auth.passkeys.register({
		challengeId,
		name,
		response: passkey.register(options.challenge),
	});
	return passkey;
}

async function signInWith(
	passkey: SoftPasskey,
	userId: string,
	origin = ORIGIN,
) {
	const { challengeId, options } = await clientFor({
		origin,
	}).auth.passkeys.startSignIn();
	const resHeaders = new Headers();
	const result = await clientFor({ resHeaders, origin }).auth.passkeys.signIn({
		challengeId,
		response: passkey.assert(options.challenge, userId, origin),
	});
	return { result, token: sessionCookie(resHeaders) };
}

describe("adding passkeys", () => {
	test("registration options name this host and ask for a verified, discoverable key", async () => {
		const user = await createUser();
		const { options } = await user.client.auth.passkeys.startRegistration();
		expect(options.rp.id).toBe("localhost");
		expect(options.authenticatorSelection).toMatchObject({
			residentKey: "required",
			userVerification: "required",
		});
		expect(options.user.name).toBe(user.email);
	});

	test("a passkey is listed with its name, and can be deleted", async () => {
		const user = await createUser();
		const passkey = await addPasskey(user, undefined, "  Phone  ");
		const list = await user.client.auth.passkeys.list();
		expect(list).toHaveLength(1);
		expect(list[0]).toMatchObject({ id: b64url(passkey.id), name: "Phone" });
		expect(list[0]).not.toHaveProperty("publicKey");

		await user.client.auth.passkeys.remove({ id: b64url(passkey.id) });
		expect(await user.client.auth.passkeys.list()).toHaveLength(0);
	});

	test("needs a browser session", async () => {
		await expectCode(
			clientFor().auth.passkeys.startRegistration(),
			"UNAUTHORIZED",
		);
		await expectCode(clientFor().auth.passkeys.list(), "UNAUTHORIZED");
	});

	test("someone else's passkey can't be deleted", async () => {
		const owner = await createUser();
		const other = await createUser();
		const passkey = await addPasskey(owner);
		await expectCode(
			other.client.auth.passkeys.remove({ id: b64url(passkey.id) }),
			"NOT_FOUND",
		);
		expect(await owner.client.auth.passkeys.list()).toHaveLength(1);
	});

	test("a challenge works once, and only for the user it was made for", async () => {
		const user = await createUser();
		const other = await createUser();
		const { challengeId, options } =
			await user.client.auth.passkeys.startRegistration();
		const passkey = new SoftPasskey();

		await expectCode(
			other.client.auth.passkeys.register({
				challengeId,
				name: "Stolen",
				response: passkey.register(options.challenge),
			}),
			"BAD_REQUEST",
		);
		// The failed attempt used it up.
		await expectCode(
			user.client.auth.passkeys.register({
				challengeId,
				name: "Laptop",
				response: passkey.register(options.challenge),
			}),
			"BAD_REQUEST",
		);
	});

	test("refuses a key for another site, another origin, or without user verification", async () => {
		const user = await createUser();
		for (const [passkey, origin] of [
			[new SoftPasskey("evil.example"), ORIGIN],
			[new SoftPasskey(), "http://sub.localhost:3000"],
			[new SoftPasskey("localhost", false), ORIGIN],
		] as const) {
			const { challengeId, options } =
				await user.client.auth.passkeys.startRegistration();
			await expectCode(
				user.client.auth.passkeys.register({
					challengeId,
					name: "Bad",
					response: passkey.register(options.challenge, origin),
				}),
				"BAD_REQUEST",
			);
		}
		expect(await user.client.auth.passkeys.list()).toHaveLength(0);
	});

	test("the same passkey can't be added twice", async () => {
		const user = await createUser();
		const passkey = await addPasskey(user);
		await expect(addPasskey(user, passkey)).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});
});

describe("signing in with a passkey", () => {
	test("gets a working session and records when it was used", async () => {
		const user = await createUser();
		const passkey = await addPasskey(user);

		const { result, token } = await signInWith(passkey, user.id);
		expect(result.user.id).toBe(user.id);
		expect(token).toBeDefined();
		const me = await clientFor({ token }).auth.me();
		expect(me.user.id).toBe(user.id);

		const [stored] = await user.client.auth.passkeys.list();
		expect(stored?.lastUsedAt).toBeNumber();
	});

	test("skips the two-factor code, which the password still needs", async () => {
		const user = await createUser();
		const { secret } = await user.client.auth.twoFactor.startSetup({
			password: PASSWORD,
		});
		await user.client.auth.twoFactor.enable({
			code: totpCode(secret, totpStep()),
		});
		const passkey = await addPasskey(user);

		const password = await clientFor().auth.signIn({
			email: user.email,
			password: PASSWORD,
		});
		expect(password.twoFactorRequired).toBe(true);

		const { token } = await signInWith(passkey, user.id);
		expect(token).toBeDefined();
	});

	test("works from the dev server's port on the same host", async () => {
		const user = await createUser();
		const passkey = await addPasskey(user);
		const { token } = await signInWith(
			passkey,
			user.id,
			"http://localhost:5173",
		);
		expect(token).toBeDefined();
	});

	test("a challenge can't be replayed", async () => {
		const user = await createUser();
		const passkey = await addPasskey(user);
		const { challengeId, options } =
			await clientFor().auth.passkeys.startSignIn();
		const response = passkey.assert(options.challenge, user.id);

		await clientFor().auth.passkeys.signIn({ challengeId, response });
		await expectCode(
			clientFor().auth.passkeys.signIn({ challengeId, response }),
			"UNAUTHORIZED",
		);
	});

	test("a deleted passkey no longer signs in", async () => {
		const user = await createUser();
		const passkey = await addPasskey(user);
		await user.client.auth.passkeys.remove({ id: b64url(passkey.id) });
		await expectCode(signInWith(passkey, user.id), "UNAUTHORIZED");
	});

	test("refuses a forged signature, a wrong owner, or a counter that went back", async () => {
		const user = await createUser();
		const other = await createUser();
		const passkey = await addPasskey(user);

		// Same credential id, different key.
		const forged = new SoftPasskey();
		forged.id = passkey.id;
		await expectCode(signInWith(forged, user.id), "UNAUTHORIZED");

		await expectCode(signInWith(passkey, other.id), "UNAUTHORIZED");

		passkey.counter = 5;
		await signInWith(passkey, user.id);
		passkey.counter = 3;
		await expectCode(signInWith(passkey, user.id), "UNAUTHORIZED");
	});

	test("refuses an assertion without user verification", async () => {
		const user = await createUser();
		const passkey = await addPasskey(user);
		passkey.userVerified = false;
		await expectCode(signInWith(passkey, user.id), "UNAUTHORIZED");
		passkey.userVerified = true;
		await signInWith(passkey, user.id);
	});

	test("a user's passkeys go when the user is deleted", async () => {
		const user = await createUser();
		await addPasskey(user);
		await sql`DELETE FROM auth_user WHERE id = ${user.id}`;
		const rows =
			await sql`SELECT 1 FROM auth_passkey WHERE userId = ${user.id}`;
		expect(rows).toHaveLength(0);
	});
});
