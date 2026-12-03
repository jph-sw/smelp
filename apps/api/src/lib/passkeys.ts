import type { StoredPasskey } from "@smelp/auth";
import { DB, type tables } from "@smelp/db";
import { createSecretToken, hashSecretToken } from "./tokens";

const sql = new DB().sqlite;

const CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;

/** Keeps a WebAuthn challenge until the browser answers. Returns the token that names it. */
export async function storePasskeyChallenge(
	challenge: string,
	userId: string | null,
) {
	const token = createSecretToken();
	const now = Date.now();
	const row: tables["auth_passkey_challenge"] = {
		tokenHash: hashSecretToken(token),
		userId,
		challenge,
		expiresAt: now + CHALLENGE_LIFETIME_MS,
	};
	await sql.begin(async (tx) => {
		await tx`DELETE FROM auth_passkey_challenge WHERE expiresAt <= ${now}`;
		await tx`INSERT INTO auth_passkey_challenge ${tx(row)}`;
	});
	return token;
}

/**
 * Takes the challenge out, so it works once. Null when it's unknown, expired, or
 * was made for someone else (or for sign-in, when userId is null).
 */
export async function takePasskeyChallenge(
	token: string,
	userId: string | null,
) {
	const [row] = (await sql`
		DELETE FROM auth_passkey_challenge WHERE tokenHash = ${hashSecretToken(token)}
		RETURNING *
	`) as tables["auth_passkey_challenge"][];
	if (!row || row.expiresAt <= Date.now() || row.userId !== userId) return null;
	return row.challenge;
}

export const toStoredPasskey = (
	row: tables["auth_passkey"],
): StoredPasskey => ({
	id: row.id,
	publicKey: row.publicKey,
	counter: row.counter,
	transports: row.transports ? JSON.parse(row.transports) : null,
});

export async function findUserPasskeys(userId: string) {
	return (await sql`
		SELECT * FROM auth_passkey WHERE userId = ${userId} ORDER BY createdAt
	`) as tables["auth_passkey"][];
}

export async function findPasskey(id: string) {
	return (
		(await sql`SELECT * FROM auth_passkey WHERE id = ${id}`) as tables["auth_passkey"][]
	)[0];
}
