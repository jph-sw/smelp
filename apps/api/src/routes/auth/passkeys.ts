import { ORPCError } from "@orpc/server";
import {
	Auth,
	knownTransports,
	passkeyRegistrationOptions,
	passkeySignInOptions,
	relyingParty,
	verifyPasskeyRegistration,
	verifyPasskeySignIn,
} from "@smelp/auth";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireSession } from "../../lib/access";
import { appUrlFromHeaders } from "../../lib/app-url";
import {
	findPasskey,
	findUserPasskeys,
	storePasskeyChallenge,
	takePasskeyChallenge,
	toStoredPasskey,
} from "../../lib/passkeys";
import { enforceRateLimit, RateLimiter } from "../../lib/rate-limit";
import { SecretTokenInput } from "../../lib/tokens";
import { base } from "../../orpc";
import { publicUser, setSessionCookie } from "./signin";

const sql = new DB().sqlite;
const auth = new Auth();

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const signInsByIp = new RateLimiter(50, FIFTEEN_MINUTES);
const changesByUser = new RateLimiter(20, FIFTEEN_MINUTES);
const MAX_PASSKEYS = 25;

const rpFor = (headers: Headers) =>
	relyingParty(appUrlFromHeaders(headers), headers.get("origin"));

// Base64url fields from the browser. The caps only stop absurd payloads; the
// WebAuthn library checks everything else.
const Base64Url = v.pipe(v.string(), v.maxLength(16_384));
const CredentialId = v.pipe(v.string(), v.minLength(1), v.maxLength(1366));

const RegistrationResponse = v.object({
	id: CredentialId,
	rawId: CredentialId,
	type: v.literal("public-key"),
	response: v.object({
		clientDataJSON: Base64Url,
		attestationObject: Base64Url,
		transports: v.optional(
			v.pipe(
				v.array(v.pipe(v.string(), v.maxLength(32))),
				v.maxLength(10),
				v.transform(knownTransports),
			),
		),
	}),
	clientExtensionResults: v.optional(v.object({}), {}),
});

const AuthenticationResponse = v.object({
	id: CredentialId,
	rawId: CredentialId,
	type: v.literal("public-key"),
	response: v.object({
		clientDataJSON: Base64Url,
		authenticatorData: Base64Url,
		signature: Base64Url,
		userHandle: v.optional(Base64Url),
	}),
	clientExtensionResults: v.optional(v.object({}), {}),
});

const NameInput = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, "Give the passkey a name."),
	v.maxLength(64),
);

const notRecognized = () =>
	new ORPCError("UNAUTHORIZED", {
		message: "That passkey didn't work. Try again, or use your password.",
	});

const describe = (row: tables["auth_passkey"]) => ({
	id: row.id,
	name: row.name,
	createdAt: row.createdAt,
	lastUsedAt: row.lastUsedAt,
});

export const listPasskeys = base.handler(async ({ context }) => {
	const session = await requireSession(context.headers);
	return (await findUserPasskeys(session.userId)).map(describe);
});

export const startPasskeyRegistration = base.handler(async ({ context }) => {
	const session = await requireSession(context.headers);
	enforceRateLimit(changesByUser, session.userId);

	const existing = (await findUserPasskeys(session.userId)).map(
		toStoredPasskey,
	);
	if (existing.length >= MAX_PASSKEYS) {
		throw new ORPCError("BAD_REQUEST", {
			message: `You can have up to ${MAX_PASSKEYS} passkeys. Delete one first.`,
		});
	}
	const user = (
		(await sql`SELECT * FROM auth_user WHERE id = ${session.userId}`) as tables["auth_user"][]
	)[0];
	if (!user) throw new ORPCError("UNAUTHORIZED");

	const options = await passkeyRegistrationOptions(
		rpFor(context.headers),
		{
			id: user.id,
			email: user.email,
			displayName: user.fullName || user.email,
		},
		existing,
	);
	const challengeId = await storePasskeyChallenge(
		options.challenge,
		session.userId,
	);
	return { challengeId, options };
});

export const registerPasskey = base
	.input(
		v.object({
			challengeId: SecretTokenInput,
			name: NameInput,
			response: RegistrationResponse,
		}),
	)
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		enforceRateLimit(changesByUser, session.userId);

		const challenge = await takePasskeyChallenge(
			input.challengeId,
			session.userId,
		);
		if (challenge === null) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Adding the passkey took too long. Try again.",
			});
		}

		const credential = await verifyPasskeyRegistration(
			rpFor(context.headers),
			input.response,
			challenge,
		);
		if (!credential) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Your device's answer didn't check out. Try again.",
			});
		}

		const row: tables["auth_passkey"] = {
			id: credential.id,
			userId: session.userId,
			name: input.name,
			publicKey: credential.publicKey,
			counter: credential.counter,
			transports: credential.transports
				? JSON.stringify(credential.transports)
				: null,
			createdAt: Date.now(),
			lastUsedAt: null,
		};
		const inserted = await sql`
			INSERT INTO auth_passkey ${sql(row)} ON CONFLICT (id) DO NOTHING RETURNING id
		`;
		if (inserted.length === 0) {
			throw new ORPCError("CONFLICT", {
				message: "This passkey is already added.",
			});
		}
		return describe(row);
	});

export const removePasskey = base
	.input(v.object({ id: CredentialId }))
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		const deleted = await sql`
			DELETE FROM auth_passkey WHERE id = ${input.id} AND userId = ${session.userId}
			RETURNING id
		`;
		if (deleted.length === 0) throw new ORPCError("NOT_FOUND");
		return { success: true };
	});

// Public: anyone may ask to sign in. The challenge isn't tied to anyone yet.
export const startPasskeySignIn = base.handler(async ({ context }) => {
	enforceRateLimit(signInsByIp, context.ip);
	const options = await passkeySignInOptions(rpFor(context.headers));
	const challengeId = await storePasskeyChallenge(options.challenge, null);
	return { challengeId, options };
});

// A passkey is something you have, unlocked by a PIN or biometrics (user
// verification is required), so it stands in for both the password and the
// two-factor code.
export const signInWithPasskey = base
	.input(
		v.object({
			challengeId: SecretTokenInput,
			response: AuthenticationResponse,
		}),
	)
	.handler(async ({ input, context }) => {
		enforceRateLimit(signInsByIp, context.ip);

		const challenge = await takePasskeyChallenge(input.challengeId, null);
		if (challenge === null) throw notRecognized();

		const row = await findPasskey(input.response.id);
		if (!row) throw notRecognized();
		const passkey = toStoredPasskey(row);

		const counter = await verifyPasskeySignIn(
			rpFor(context.headers),
			input.response,
			challenge,
			passkey,
			row.userId,
		);
		if (counter === null) throw notRecognized();

		// Conditional, so a cloned authenticator racing the real one can't both win.
		const claimed = await sql`
			UPDATE auth_passkey SET counter = ${counter}, lastUsedAt = ${Date.now()}
			WHERE id = ${row.id} AND counter = ${row.counter}
			RETURNING id
		`;
		if (claimed.length === 0) throw notRecognized();

		const user = (
			(await sql`SELECT * FROM auth_user WHERE id = ${row.userId}`) as tables["auth_user"][]
		)[0];
		if (!user) throw notRecognized();

		const { session } = await auth.completeSignIn(
			user,
			context.headers.get("user-agent"),
		);
		setSessionCookie(context.resHeaders, session.authSessionToken);
		return { user: publicUser(user) };
	});
