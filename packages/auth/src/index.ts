/*
  this was inspired by https://raw.githubusercontent.com/lucia-auth/lucia
*/

import { timingSafeEqual } from "node:crypto";
import { DB, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import type { SQL } from "bun";
import { type Permission, roleHasPermission } from "./permission";

export * from "./passkey";
export * from "./totp";
export { type Permission, roleHasPermission };

const DUMMY_PASSWORD_HASH = Bun.password.hashSync(crypto.randomUUID(), {
	algorithm: "argon2id",
});

const MAX_USER_AGENT_LENGTH = 512;

export class Auth {
	authSessionExpiresInSeconds = 60 * 60 * 24 * 10; // 10 tage
	authSessionMaxAgeSeconds = 60 * 60 * 24 * 30; // 30 days
	private sql: SQL;

	constructor() {
		this.sql = new DB().sqlite;
	}

	async isInstanceAdmin(userId: string): Promise<boolean> {
		const user = (await this
			.sql`SELECT * FROM auth_user WHERE id = ${userId}`) as tables["auth_user"][];
		return user[0]?.role === "admin";
	}

	hashPassword(password: string): Promise<string> {
		return Bun.password.hash(password, { algorithm: "argon2id" });
	}

	async verifyPassword(userId: string, password: string): Promise<boolean> {
		const accounts = (await this
			.sql`SELECT password FROM auth_account WHERE userId = ${userId} AND providerId = 'password'`) as Pick<
			tables["auth_account"],
			"password"
		>[];
		return Bun.password.verify(
			password,
			accounts[0]?.password ?? DUMMY_PASSWORD_HASH,
		);
	}

	async userHasPermission(
		userId: string,
		spaceId: string,
		permission: Permission,
	): Promise<boolean> {
		if (await this.isInstanceAdmin(userId)) {
			return true;
		}

		const members = (await this
			.sql`SELECT * FROM auth_space_member WHERE spaceId = ${spaceId} AND userId = ${userId}`) as tables["auth_space_member"][];
		const member = members[0];

		if (member == null) {
			return false;
		}

		return roleHasPermission(member.role, permission);
	}

	async signIn(
		email: string,
		password: string,
		userAgent: string | null = null,
	) {
		let user: tables["auth_user"] | null = null;
		let account: tables["auth_account"] | null = null;

		const users = (await this
			.sql`SELECT * FROM auth_user WHERE email = ${email}`) as tables["auth_user"][];
		user = users[0] ?? null;

		if (user != null) {
			// for now only password is supported
			const accounts = (await this
				.sql`SELECT * FROM auth_account WHERE userId = ${user.id} AND providerId = 'password'`) as tables["auth_account"][];
			account = accounts[0] ?? null;
		}

		/* always run a verify, even when the user/account is unknown, so that
       response timing and error handling don't reveal whether the email exists */
		const isMatch = await Bun.password.verify(
			password,
			account?.password ?? DUMMY_PASSWORD_HASH,
		);

		if (user == null || account == null || !isMatch) {
			return null;
		}

		// The password alone isn't enough: the caller has to collect a code first.
		if (await this.hasTwoFactor(user.id)) {
			return { twoFactorRequired: true as const, user };
		}

		return {
			twoFactorRequired: false as const,
			...(await this.completeSignIn(user, userAgent)),
		};
	}

	async hasTwoFactor(userId: string): Promise<boolean> {
		const rows = await this
			.sql`SELECT 1 FROM auth_two_factor WHERE userId = ${userId} AND enabledAt IS NOT NULL`;
		return rows.length > 0;
	}

	// Issues the session once every factor has been checked.
	async completeSignIn(
		user: tables["auth_user"],
		userAgent: string | null = null,
	) {
		const session = await this.createAuthSession(user.id, userAgent);

		eventBus.emit({
			type: "auth.signin",
			actorId: user.id,
			workspaceId: "",
			entityId: "",
			payload: {
				sessionId: session.authSession.id,
				username: user.displayName,
			},
		});

		return { session, user };
	}

	// `admit` runs inside the write transaction, so its checks and the insert can't
	// interleave with another sign-up. It throws to refuse the sign-up. Its `created`
	// runs in the same transaction once the user exists, and can throw to undo it.
	async signUp(
		email: string,
		fullName: string,
		displayName: string,
		password: string,
		admit: () => Promise<{
			role: "admin" | "user";
			emailVerified: boolean;
			created?: (user: tables["auth_user"]) => Promise<void>;
		}> = async () => ({ role: "user", emailVerified: true }),
		userAgent: string | null = null,
	) {
		const passwordHash = await this.hashPassword(password);

		const { user, session } = await this.sql.begin("IMMEDIATE", async () => {
			const { role, emailVerified, created } = await admit();
			const now = Date.now();
			const userId = this.generateRandomId();

			const user: tables["auth_user"] = {
				id: userId,
				fullName: fullName,
				displayName: displayName,
				email: email,
				createdAt: now,
				updatedAt: now,
				role,
				image: null,
				emailVerified: emailVerified ? 1 : 0,
			};

			const account: tables["auth_account"] = {
				id: this.generateRandomId(),
				userId: userId,
				accountId: this.generateRandomId(),
				providerId: "password",
				password: passwordHash,
				createdAt: now,
				updatedAt: now,
				accessToken: null,
				refreshToken: null,
				accessTokenExpiresAt: null,
				refreshTokenExpiresAt: null,
				scope: null,
				idToken: null,
			};

			await this.sql`INSERT INTO auth_user ${this.sql(user)}`;
			await this.sql`INSERT INTO auth_account ${this.sql(account)}`;
			await created?.(user);
			const session = await this.createAuthSession(userId, userAgent);
			return { user, session };
		});

		eventBus.emit({
			type: "auth.signup",
			actorId: user.id,
			workspaceId: "",
			entityId: "",
			payload: {
				sessionId: session.authSession.id,
				username: user.displayName,
			},
		});

		return { session, user };
	}

	async createAuthSession(
		userId: string,
		userAgent: string | null = null,
	): Promise<AuthSessionAndAuthSessionToken> {
		const now = Date.now();

		const id = this.generateRandomId();

		const secret = new Uint8Array(32);
		crypto.getRandomValues(secret);

		const secretHashBuffer = await crypto.subtle.digest("SHA-256", secret);
		const secretHash = new Uint8Array(secretHashBuffer);
		const token = `${id}.${secret.toBase64()}`;

		const authSession: tables["auth_session"] = {
			id,
			userId: userId,
			secretHash,
			tokenLastVerifiedAt: now,
			createdAt: now,
			userAgent: userAgent?.slice(0, MAX_USER_AGENT_LENGTH) || null,
		};

		await this.sql`INSERT INTO auth_session ${this.sql(authSession)}`;

		const authSessionAndAuthSessionToken: AuthSessionAndAuthSessionToken = {
			authSession,
			authSessionToken: token,
		};

		return authSessionAndAuthSessionToken;
	}

	private async verifyAuthSessionToken(
		authSessionToken: string,
	): Promise<tables["auth_session"] | null> {
		const tokenParts = authSessionToken.split(".");
		if (tokenParts.length !== 2) {
			return null;
		}
		const authSessionId = tokenParts[0];
		const encodedAuthSessionSecret = tokenParts[1];

		let authSessionSecret: Uint8Array;
		try {
			authSessionSecret = Uint8Array.fromBase64(encodedAuthSessionSecret ?? "");
		} catch {
			return null;
		}

		const authSessions = (await this
			.sql`SELECT * FROM auth_session WHERE id = ${authSessionId}`) as tables["auth_session"][];
		const authSession = authSessions[0];

		if (authSession == null) {
			return null;
		}

		const authSessionSecretHashBuffer = await crypto.subtle.digest(
			"SHA-256",
			authSessionSecret as Uint8Array<ArrayBuffer>,
		);
		const authSessionSecretHash = new Uint8Array(authSessionSecretHashBuffer);
		const secretCorrect = this.constantTimeEqual(
			authSessionSecretHash,
			authSession.secretHash,
		);
		if (!secretCorrect) {
			return null;
		}

		return authSession;
	}

	async validateAuthSessionToken(
		authSessionToken: string,
	): Promise<tables["auth_session"] | null> {
		const now = Date.now();
		const authSession = await this.verifyAuthSessionToken(authSessionToken);

		if (authSession == null) {
			return null;
		}

		if (this.isExpired(authSession, now)) {
			return null;
		}

		if (now - authSession.tokenLastVerifiedAt >= 60 * 60 * 1000) {
			authSession.tokenLastVerifiedAt = now;

			await this
				.sql`UPDATE auth_session SET tokenLastVerifiedAt = ${now} WHERE id = ${authSession.id}`;
		}

		return authSession;
	}

	isExpired(
		authSession: Pick<
			tables["auth_session"],
			"tokenLastVerifiedAt" | "createdAt"
		>,
		now = Date.now(),
	): boolean {
		return (
			now - authSession.tokenLastVerifiedAt >=
				this.authSessionExpiresInSeconds * 1000 ||
			now - authSession.createdAt >= this.authSessionMaxAgeSeconds * 1000
		);
	}

	// The user's sessions that still sign someone in, most recently active first.
	async listUserSessions(userId: string) {
		const rows = (await this.sql`
			SELECT id, userAgent, createdAt, tokenLastVerifiedAt FROM auth_session
			WHERE userId = ${userId}
			ORDER BY tokenLastVerifiedAt DESC, createdAt DESC
		`) as Pick<
			tables["auth_session"],
			"id" | "userAgent" | "createdAt" | "tokenLastVerifiedAt"
		>[];
		return rows.filter((row) => !this.isExpired(row));
	}

	// Only ever one of the user's own sessions. False when there was none to end.
	async invalidateUserSession(
		userId: string,
		authSessionId: string,
	): Promise<boolean> {
		const deleted = await this.sql`
			DELETE FROM auth_session WHERE id = ${authSessionId} AND userId = ${userId}
			RETURNING id
		`;
		return deleted.length > 0;
	}

	// Signs the user out everywhere but the session they're using. Returns how many ended.
	async invalidateOtherUserSessions(
		userId: string,
		keepAuthSessionId: string,
	): Promise<number> {
		const deleted = await this.sql`
			DELETE FROM auth_session WHERE userId = ${userId} AND id != ${keepAuthSessionId}
			RETURNING id
		`;
		return deleted.length;
	}

	async invalidateAuthSession(authSessionId: string): Promise<void> {
		await this.sql`DELETE FROM auth_session WHERE id = ${authSessionId}`;
	}

	async invalidateAuthSessionToken(authSessionToken: string): Promise<void> {
		const authSession = await this.verifyAuthSessionToken(authSessionToken);
		if (authSession != null) {
			await this.invalidateAuthSession(authSession.id);
		}
	}

	generateRandomId(): string {
		const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";

		const bytes = new Uint8Array(16);

		crypto.getRandomValues(bytes);

		let id = "";
		for (const byte of bytes) {
			id += alphabet[byte >> 3];
		}
		return id;
	}

	constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
		return a.byteLength === b.byteLength && timingSafeEqual(a, b);
	}
}

interface AuthSessionAndAuthSessionToken {
	authSession: tables["auth_session"];
	authSessionToken: string;
}
