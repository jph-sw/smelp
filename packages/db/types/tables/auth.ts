export type auth_session = {
	id: string;
	userId: string;
	secretHash: Uint8Array;
	tokenLastVerifiedAt: number;
	createdAt: number;
	userAgent: string | null;
};

export type auth_user = {
	id: string;
	fullName: string;
	displayName: string;
	email: string;
	role: string | null;
	image: string | null;
	/** 0 until they confirm the address, for public sign-ups on an instance with email. */
	emailVerified: number;
	createdAt: number;
	updatedAt: number;
};

export type auth_account = {
	id: string;
	userId: string;
	accountId: string;
	providerId: string;
	accessToken: string | null;
	refreshToken: string | null;
	accessTokenExpiresAt: number | null;
	refreshTokenExpiresAt: number | null;
	scope: string | null;
	idToken: string | null;
	password: string | null;
	createdAt: number;
	updatedAt: number;
};

export type auth_space = {
	id: string;
	name: string;
	ownerId: string;
	createdAt: number;
	updatedAt: number;
};

export type SpaceRole = "guest" | "member" | "admin";

export type auth_space_member = {
	id: string;
	spaceId: string;
	userId: string;
	role: SpaceRole;
	createdAt: number;
};

export type auth_space_invite = {
	id: string;
	spaceId: string;
	email: string | null;
	role: SpaceRole;
	invitedByUserId: string;
	createdAt: number;
	acceptedAt: number | null;
	tokenHash: string | null;
	expiresAt: number;
};

export type auth_password_reset = {
	id: string;
	userId: string;
	tokenHash: string;
	createdByUserId: string | null;
	createdAt: number;
	expiresAt: number;
	usedAt: number | null;
};

export type auth_email_verification = {
	id: string;
	userId: string;
	email: string;
	tokenHash: string;
	createdAt: number;
	expiresAt: number;
	usedAt: number | null;
};

/** An authenticator app. Sign-in asks for its code once enabledAt is set. */
export type auth_two_factor = {
	userId: string;
	/** Base32, as the authenticator app was given it. Never sent back after setup. */
	secret: string;
	enabledAt: number | null;
	/** The 30 second window of the last accepted code, which can't be used again. */
	lastUsedStep: number;
	createdAt: number;
};

export type auth_recovery_code = {
	id: string;
	userId: string;
	codeHash: string;
	usedAt: number | null;
	createdAt: number;
};

/** A correct password that still owes a second-factor code. */
export type auth_two_factor_challenge = {
	tokenHash: string;
	userId: string;
	attempts: number;
	createdAt: number;
	expiresAt: number;
};

/** A passkey: a WebAuthn credential that signs in on its own. */
export type auth_passkey = {
	/** The credential id, base64url. */
	id: string;
	userId: string;
	name: string;
	/** The COSE public key from registration. */
	publicKey: Uint8Array;
	/** The authenticator's signature counter; most passkeys leave it at 0. */
	counter: number;
	/** JSON array of transports, like ["internal","hybrid"], or null. */
	transports: string | null;
	createdAt: number;
	lastUsedAt: number | null;
};

/** A WebAuthn challenge waiting for an answer. userId is null for sign-in. */
export type auth_passkey_challenge = {
	tokenHash: string;
	userId: string | null;
	challenge: string;
	expiresAt: number;
};

export type auth_user_avatar = {
	userId: string;
	contentType: string;
	data: Uint8Array;
	updatedAt: number;
};

export type api_token = {
	id: string;
	userId: string;
	name: string;
	secretHash: string;
	createdAt: number;
	/** null until the token is first used. */
	lastUsedAt: number | null;
	/** null for a token that never expires. */
	expiresAt: number | null;
	/** The OAuth client this grant belongs to; null for a personal token. */
	clientId: string | null;
	/** Hash of an OAuth grant's refresh token; null for a personal token. */
	refreshHash: string | null;
	/** When an OAuth grant's access token stops working; null for a personal token. */
	secretExpiresAt: number | null;
};

export type oauth_client = {
	id: string;
	name: string;
	/** JSON array of the exact addresses the client may send people back to. */
	redirectUris: string;
	createdAt: number;
};

export type oauth_code = {
	codeHash: string;
	clientId: string;
	userId: string;
	redirectUri: string;
	/** PKCE S256 challenge: BASE64URL(SHA256(code_verifier)). */
	codeChallenge: string;
	expiresAt: number;
};
