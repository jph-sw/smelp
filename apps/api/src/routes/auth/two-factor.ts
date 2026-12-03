import { ORPCError } from "@orpc/server";
import { Auth, generateTotpSecret, matchTotpStep, totpUri } from "@smelp/auth";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireSession } from "../../lib/access";
import { enforceRateLimit, RateLimiter } from "../../lib/rate-limit";
import { SecretTokenInput } from "../../lib/tokens";
import {
	attemptSignInChallenge,
	countRecoveryCodesLeft,
	findTwoFactor,
	finishSignInChallenge,
	redeemSecondFactor,
	removeTwoFactor,
	replaceRecoveryCodes,
} from "../../lib/two-factor";
import { base } from "../../orpc";
import { publicUser, setSessionCookie } from "./signin";

const sql = new DB().sqlite;
const auth = new Auth();

const FIFTEEN_MINUTES = 15 * 60 * 1000;
// Across challenges, so starting sign-in over doesn't buy more guesses.
const codesByUser = new RateLimiter(10, FIFTEEN_MINUTES);
const codesByIp = new RateLimiter(50, FIFTEEN_MINUTES);
const changesByUser = new RateLimiter(10, FIFTEEN_MINUTES);

const CodeInput = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64));
const PasswordInput = v.pipe(v.string(), v.minLength(1), v.maxLength(128));

const wrongCode = () =>
	new ORPCError("BAD_REQUEST", { message: "That code isn't right." });

const expiredChallenge = () =>
	new ORPCError("UNAUTHORIZED", {
		message: "This sign-in has expired. Sign in again.",
	});

async function requirePassword(userId: string, password: string) {
	if (!(await auth.verifyPassword(userId, password))) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Your password is incorrect.",
		});
	}
}

// Public: the challenge from signIn is the proof that the password was right.
export const verifySignInCode = base
	.input(v.object({ challenge: SecretTokenInput, code: CodeInput }))
	.handler(async ({ input, context }) => {
		enforceRateLimit(codesByIp, context.ip);

		const userId = await attemptSignInChallenge(input.challenge);
		if (userId === null) throw expiredChallenge();
		enforceRateLimit(codesByUser, userId);

		if ((await redeemSecondFactor(userId, input.code)) === null) {
			throw wrongCode();
		}
		if (!(await finishSignInChallenge(input.challenge))) {
			throw expiredChallenge();
		}
		codesByUser.reset(userId);

		const user = (
			(await sql`SELECT * FROM auth_user WHERE id = ${userId}`) as tables["auth_user"][]
		)[0];
		if (!user) throw expiredChallenge();

		const { session } = await auth.completeSignIn(
			user,
			context.headers.get("user-agent"),
		);
		setSessionCookie(context.resHeaders, session.authSessionToken);
		return { user: publicUser(user) };
	});

export const twoFactorStatus = base.handler(async ({ context }) => {
	const session = await requireSession(context.headers);
	const twoFactor = await findTwoFactor(session.userId);
	const enabled = twoFactor?.enabledAt != null;
	return {
		enabled,
		recoveryCodesLeft: enabled
			? await countRecoveryCodesLeft(session.userId)
			: 0,
	};
});

// The secret is only ever sent here, before two-factor is on. Starting again
// replaces a setup that was never confirmed.
export const startTwoFactorSetup = base
	.input(v.object({ password: PasswordInput }))
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		enforceRateLimit(changesByUser, session.userId);
		await requirePassword(session.userId, input.password);

		const existing = await findTwoFactor(session.userId);
		if (existing?.enabledAt != null) {
			throw new ORPCError("CONFLICT", {
				message: "Two-factor authentication is already on.",
			});
		}

		const secret = generateTotpSecret();
		const row: tables["auth_two_factor"] = {
			userId: session.userId,
			secret,
			enabledAt: null,
			lastUsedStep: 0,
			createdAt: Date.now(),
		};
		await sql`INSERT OR REPLACE INTO auth_two_factor ${sql(row)}`;

		const user = (
			await sql`SELECT email FROM auth_user WHERE id = ${session.userId}`
		)[0] as Pick<tables["auth_user"], "email">;
		return { secret, uri: totpUri(secret, "smelp", user.email) };
	});

export const enableTwoFactor = base
	.input(v.object({ code: CodeInput }))
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		enforceRateLimit(changesByUser, session.userId);

		const pending = await findTwoFactor(session.userId);
		if (!pending || pending.enabledAt !== null) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Start setting up two-factor authentication first.",
			});
		}

		const step = matchTotpStep(
			pending.secret,
			input.code.replace(/\s/g, ""),
			0,
		);
		if (step === null) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"That code isn't right. Check that your device's clock is set automatically.",
			});
		}

		const recoveryCodes = await sql.begin(async (tx) => {
			const enabled = await tx`
				UPDATE auth_two_factor SET enabledAt = ${Date.now()}, lastUsedStep = ${step}
				WHERE userId = ${session.userId} AND enabledAt IS NULL AND secret = ${pending.secret}
				RETURNING userId
			`;
			if (enabled.length === 0) {
				throw new ORPCError("CONFLICT", {
					message: "Two-factor setup changed meanwhile. Start again.",
				});
			}
			// Whoever might have signed in with a leaked password is signed out.
			await tx`DELETE FROM auth_session WHERE userId = ${session.userId} AND id != ${session.id}`;
			return replaceRecoveryCodes(tx, session.userId);
		});

		changesByUser.reset(session.userId);
		return { recoveryCodes };
	});

export const disableTwoFactor = base
	.input(v.object({ password: PasswordInput, code: CodeInput }))
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		enforceRateLimit(changesByUser, session.userId);
		await requirePassword(session.userId, input.password);

		if ((await redeemSecondFactor(session.userId, input.code)) === null) {
			throw wrongCode();
		}
		await removeTwoFactor(session.userId);
		changesByUser.reset(session.userId);
		return { success: true };
	});

export const regenerateRecoveryCodes = base
	.input(v.object({ code: CodeInput }))
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		enforceRateLimit(changesByUser, session.userId);

		if ((await redeemSecondFactor(session.userId, input.code)) === null) {
			throw wrongCode();
		}
		const recoveryCodes = await sql.begin((tx) =>
			replaceRecoveryCodes(tx, session.userId),
		);
		changesByUser.reset(session.userId);
		return { recoveryCodes };
	});
