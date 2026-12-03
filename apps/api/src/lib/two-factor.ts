import { matchTotpStep } from "@smelp/auth";
import { DB, type tables } from "@smelp/db";
import type { SQL } from "bun";
import { createSecretToken, hashSecretToken } from "./tokens";

const sql = new DB().sqlite;

const CHALLENGE_LIFETIME_MS = 10 * 60 * 1000;
export const MAX_CHALLENGE_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 10;
// No 0/o or 1/l, so a code copied off paper reads back the same.
const RECOVERY_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

export async function findTwoFactor(userId: string) {
	return (
		(await sql`SELECT * FROM auth_two_factor WHERE userId = ${userId}`) as tables["auth_two_factor"][]
	)[0];
}

export async function countRecoveryCodesLeft(userId: string) {
	const [row] = (await sql`
		SELECT COUNT(*) AS count FROM auth_recovery_code
		WHERE userId = ${userId} AND usedAt IS NULL
	`) as { count: number }[];
	return row?.count ?? 0;
}

// Ten random characters, shown as two groups of five: about 50 bits each.
function randomRecoveryCode() {
	const bytes = crypto.getRandomValues(new Uint8Array(10));
	let code = "";
	for (const byte of bytes) code += RECOVERY_ALPHABET[byte >> 3];
	return `${code.slice(0, 5)}-${code.slice(5)}`;
}

const normalizeRecoveryCode = (code: string) =>
	code.toLowerCase().replace(/[\s-]/g, "");

const hashRecoveryCode = (code: string) =>
	hashSecretToken(normalizeRecoveryCode(code));

/** Replaces any earlier codes. Returns them in plain text, the only time they're seen. */
export async function replaceRecoveryCodes(tx: SQL, userId: string) {
	const now = Date.now();
	const codes = Array.from({ length: RECOVERY_CODE_COUNT }, randomRecoveryCode);
	await tx`DELETE FROM auth_recovery_code WHERE userId = ${userId}`;
	for (const code of codes) {
		const row: tables["auth_recovery_code"] = {
			id: crypto.randomUUID(),
			userId,
			codeHash: hashRecoveryCode(code),
			usedAt: null,
			createdAt: now,
		};
		await tx`INSERT INTO auth_recovery_code ${tx(row)}`;
	}
	return codes;
}

/**
 * Checks a code from the authenticator app or an unused recovery code, and uses
 * it up: the same TOTP window or recovery code is refused the next time.
 */
export async function redeemSecondFactor(
	userId: string,
	rawCode: string,
): Promise<"totp" | "recovery" | null> {
	const code = rawCode.replace(/\s/g, "");
	const twoFactor = await findTwoFactor(userId);
	if (!twoFactor || twoFactor.enabledAt === null) return null;

	if (/^\d{6}$/.test(code)) {
		const step = matchTotpStep(twoFactor.secret, code, twoFactor.lastUsedStep);
		if (step === null) return null;
		// Conditional, so two requests racing with the same code can't both win.
		const claimed = await sql`
			UPDATE auth_two_factor SET lastUsedStep = ${step}
			WHERE userId = ${userId} AND lastUsedStep < ${step}
			RETURNING userId
		`;
		return claimed.length > 0 ? "totp" : null;
	}

	const claimed = await sql`
		UPDATE auth_recovery_code SET usedAt = ${Date.now()}
		WHERE userId = ${userId} AND codeHash = ${hashRecoveryCode(code)} AND usedAt IS NULL
		RETURNING id
	`;
	return claimed.length > 0 ? "recovery" : null;
}

/** For someone whose password was right: the token stands in for a session until they give a code. */
export async function createSignInChallenge(userId: string) {
	const token = createSecretToken();
	const now = Date.now();
	const challenge: tables["auth_two_factor_challenge"] = {
		tokenHash: hashSecretToken(token),
		userId,
		attempts: 0,
		createdAt: now,
		expiresAt: now + CHALLENGE_LIFETIME_MS,
	};
	await sql.begin(async (tx) => {
		await tx`DELETE FROM auth_two_factor_challenge WHERE expiresAt <= ${now}`;
		await tx`INSERT INTO auth_two_factor_challenge ${tx(challenge)}`;
	});
	return token;
}

/** Counts one attempt against the challenge. Null once it's expired or out of attempts. */
export async function attemptSignInChallenge(token: string) {
	const tokenHash = hashSecretToken(token);
	const [row] = (await sql`
		UPDATE auth_two_factor_challenge SET attempts = attempts + 1
		WHERE tokenHash = ${tokenHash} AND expiresAt > ${Date.now()}
			AND attempts < ${MAX_CHALLENGE_ATTEMPTS}
		RETURNING userId
	`) as Pick<tables["auth_two_factor_challenge"], "userId">[];
	if (!row) {
		await sql`DELETE FROM auth_two_factor_challenge WHERE tokenHash = ${tokenHash}`;
		return null;
	}
	return row.userId;
}

/** Ends the challenge. False if another request already finished it. */
export async function finishSignInChallenge(token: string) {
	const deleted = await sql`
		DELETE FROM auth_two_factor_challenge
		WHERE tokenHash = ${hashSecretToken(token)}
		RETURNING userId
	`;
	return deleted.length > 0;
}

/** Turns two-factor off and forgets the secret and every recovery code. */
export async function removeTwoFactor(userId: string) {
	await sql.begin(async (tx) => {
		await tx`DELETE FROM auth_two_factor WHERE userId = ${userId}`;
		await tx`DELETE FROM auth_recovery_code WHERE userId = ${userId}`;
		await tx`DELETE FROM auth_two_factor_challenge WHERE userId = ${userId}`;
	});
}
