import { Utils } from "@smelp/db";
import { createRemoteJWKSet, type JWTPayload, jwtVerify } from "jose";
import * as oauth from "oauth4webapi";
import * as v from "valibot";

// Sign-in with OpenID Connect is optional, and can offer several providers.
//
// The provider called "default" turns on when all of these are set:
//
//   OIDC_ISSUER_URL     the provider's issuer, for example https://auth.example.com/realms/main
//   OIDC_CLIENT_ID      client id registered with the provider
//   OIDC_CLIENT_SECRET  client secret registered with the provider
//   APP_URL             public address of this install; the provider is told to send
//                       people back to APP_URL/api/auth/oidc/callback
//   OIDC_BUTTON_LABEL   text of the sign-in button, defaults to "Sign in with SSO"
//
// More providers are listed by id in OIDC_PROVIDERS, like "authentik,google". Each
// reads the same settings with its id in the name, like OIDC_GOOGLE_ISSUER_URL, and
// sends people back to APP_URL/api/auth/oidc/<id>/callback.

const utils = new Utils();

export const DEFAULT_PROVIDER = "default";
const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
// One cookie per login in progress, so starting a second login in another tab
// doesn't break the first.
export const oidcCookieName = (state: string) =>
	`oidc_login_${state.slice(0, 16).replace(/[^A-Za-z0-9_-]/g, "")}`;
const LOGIN_LIFETIME_MS = 10 * 60 * 1000;
const DISCOVERY_LIFETIME_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_PENDING_LOGINS = 10_000;
const CLOCK_SKEW_SECONDS = 30;
// Only asymmetric algorithms, so an ID token can never be "signed" with a shared secret.
const SIGNING_ALGORITHMS = [
	"RS256",
	"RS384",
	"RS512",
	"PS256",
	"PS384",
	"PS512",
	"ES256",
	"ES384",
	"ES512",
	"EdDSA",
];

export type OidcConfig = {
	id: string;
	issuer: URL;
	clientId: string;
	clientSecret: string;
	label: string;
	appUrl: string;
	redirectUri: string;
	allowInsecure: boolean;
};

const isLoopback = (url: URL) =>
	["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

// The setting names one provider reads, OIDC_ISSUER_URL for "default" and
// OIDC_GOOGLE_ISSUER_URL for "google".
function settingNames(id: string) {
	const prefix =
		id === DEFAULT_PROVIDER
			? "OIDC_"
			: `OIDC_${id.toUpperCase().replaceAll("-", "_")}_`;
	return {
		issuer: `${prefix}ISSUER_URL`,
		clientId: `${prefix}CLIENT_ID`,
		clientSecret: `${prefix}CLIENT_SECRET`,
		label: `${prefix}BUTTON_LABEL`,
	};
}

const defaultLabel = (id: string) =>
	id === DEFAULT_PROVIDER
		? "Sign in with SSO"
		: `Sign in with ${id.charAt(0).toUpperCase()}${id.slice(1)}`;

type ProviderStatus = {
	id: string;
	config: OidcConfig | null;
	missing: string[];
	problem?: string;
};

function readProvider(id: string): ProviderStatus {
	const env = process.env;
	const names = settingNames(id);
	const required = {
		[names.issuer]: env[names.issuer],
		[names.clientId]: env[names.clientId],
		[names.clientSecret]: env[names.clientSecret],
		APP_URL: env.APP_URL,
	};
	const missing = Object.entries(required)
		.filter(([, value]) => !value)
		.map(([name]) => name);
	const issuerUrl = env[names.issuer];
	const clientId = env[names.clientId];
	const clientSecret = env[names.clientSecret];
	if (!issuerUrl || !clientId || !clientSecret || !env.APP_URL) {
		return { id, config: null, missing };
	}

	let issuer: URL;
	let appUrl: URL;
	try {
		issuer = new URL(issuerUrl);
		appUrl = new URL(env.APP_URL);
	} catch {
		return {
			id,
			config: null,
			missing,
			problem: `${names.issuer} or APP_URL isn't a valid address`,
		};
	}
	const allowInsecure = issuer.protocol === "http:" && isLoopback(issuer);
	if (issuer.protocol !== "https:" && !allowInsecure) {
		return {
			id,
			config: null,
			missing,
			problem: `${names.issuer} must start with https://`,
		};
	}

	const base = appUrl.origin;
	return {
		id,
		missing,
		config: {
			id,
			issuer,
			clientId,
			clientSecret,
			label: env[names.label]?.trim() || defaultLabel(id),
			appUrl: base,
			redirectUri: `${base}${oidcCallbackPath(id)}`,
			allowInsecure,
		},
	};
}

// The default provider keeps the address installs registered before there were
// several, so upgrading doesn't break any provider's redirect URI.
export const oidcCallbackPath = (id: string) =>
	id === DEFAULT_PROVIDER
		? "/api/auth/oidc/callback"
		: `/api/auth/oidc/${id}/callback`;

function readProviders(): ProviderStatus[] {
	const listed = (process.env.OIDC_PROVIDERS ?? "")
		.split(",")
		.map((id) => id.trim().toLowerCase())
		.filter(Boolean);
	const statuses: ProviderStatus[] = [readProvider(DEFAULT_PROVIDER)];
	const seenIds = new Set([DEFAULT_PROVIDER]);
	for (const id of listed) {
		if (seenIds.has(id)) {
			if (id !== DEFAULT_PROVIDER) {
				statuses.push({
					id,
					config: null,
					missing: [],
					problem: "it is listed twice in OIDC_PROVIDERS",
				});
			}
			continue;
		}
		seenIds.add(id);
		statuses.push(
			PROVIDER_ID.test(id)
				? readProvider(id)
				: {
						id,
						config: null,
						missing: [],
						problem:
							"an id in OIDC_PROVIDERS may only use a-z, 0-9 and -, up to 32 characters",
					},
		);
	}

	// Identities are stored per issuer, so two providers with one issuer would share
	// them. The first one wins.
	const seenIssuers = new Map<string, string>();
	return statuses.map((status) => {
		if (!status.config) return status;
		const key = oidcProviderId(status.config);
		const first = seenIssuers.get(key);
		if (first) {
			return {
				...status,
				config: null,
				problem: `it has the same issuer as "${first}"`,
			};
		}
		seenIssuers.set(key, status.id);
		return status;
	});
}

// The providers that are on, in the order their buttons show.
export const oidcProviders = (): OidcConfig[] =>
	readProviders().flatMap((status) => (status.config ? [status.config] : []));

export const oidcProvider = (id: string) =>
	oidcProviders().find((config) => config.id === id) ?? null;

export function logOidcStatus() {
	for (const { id, config, missing, problem } of readProviders()) {
		const name =
			id === DEFAULT_PROVIDER
				? "Sign-in with OpenID Connect"
				: `Sign-in with OpenID Connect provider "${id}"`;
		if (config) {
			utils.logger.info(`${name} is on (${config.issuer.origin})`);
		} else if (problem) {
			utils.logger.warn(`${name} is off: ${problem}`);
		} else if (
			missing.length > 0 &&
			// The default provider is simply off when none of it is set. A listed one
			// was meant to be on.
			(id !== DEFAULT_PROVIDER || missing.length < 4)
		) {
			utils.logger.warn(
				`${name} is off. Set ${missing.join(", ")} to turn it on.`,
			);
		}
	}
}

// Different providers give the same person different ids, so each issuer gets its
// own account rows. Pointing smelp at another provider can't match the old ids.
export const oidcProviderId = (config: OidcConfig) =>
	`oidc:${config.issuer.href.replace(/\/+$/, "")}`;

const hasControlCharacter = (value: string) => {
	for (const char of value) {
		const code = char.charCodeAt(0);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
};

// Only a path on this site is a safe place to send someone back to.
export function safeLocalPath(value: string | null | undefined): string | null {
	if (!value || value.length > 500) return null;
	if (!value.startsWith("/") || value.startsWith("//")) return null;
	if (value.includes("\\") || hasControlCharacter(value)) return null;
	try {
		const parsed = new URL(value, "http://local.invalid");
		const path = parsed.pathname + parsed.search + parsed.hash;
		// Parsing removes "." and ".." segments, so "/.//host" becomes "//host", which
		// a browser reads as another site. The result has to pass the same test.
		if (parsed.origin !== "http://local.invalid") return null;
		return path.startsWith("/") && !path.startsWith("//") ? path : null;
	} catch {
		return null;
	}
}

// --- Provider metadata ---------------------------------------------------------

type Provider = {
	as: oauth.AuthorizationServer;
	keys: ReturnType<typeof createRemoteJWKSet>;
};

// Per issuer, so each provider keeps its own.
const cachedProviders = new Map<
	string,
	{ at: number; provider: Promise<Provider> }
>();

function requestOptions(config: OidcConfig) {
	return {
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		...(config.allowInsecure ? { [oauth.allowInsecureRequests]: true } : {}),
	};
}

async function discover(config: OidcConfig): Promise<Provider> {
	const response = await oauth.discoveryRequest(config.issuer, {
		algorithm: "oidc",
		...requestOptions(config),
	});
	const as = await oauth.processDiscoveryResponse(config.issuer, response);
	if (!as.authorization_endpoint || !as.token_endpoint || !as.jwks_uri) {
		throw new Error("The provider's discovery document is incomplete");
	}
	// The issuer being https says nothing about the addresses its document lists. A
	// plain http jwks_uri would let anyone on the path hand us keys to sign tokens with.
	for (const endpoint of [
		as.authorization_endpoint,
		as.token_endpoint,
		as.jwks_uri,
	]) {
		const { protocol } = new URL(endpoint);
		if (
			protocol !== "https:" &&
			!(config.allowInsecure && protocol === "http:")
		) {
			throw new Error(
				`The provider's discovery document lists a non-https address: ${endpoint}`,
			);
		}
	}
	return { as, keys: createRemoteJWKSet(new URL(as.jwks_uri)) };
}

function providerFor(config: OidcConfig): Promise<Provider> {
	const key = config.issuer.href;
	const now = Date.now();
	const cached = cachedProviders.get(key);
	if (cached && now - cached.at < DISCOVERY_LIFETIME_MS) {
		return cached.provider;
	}
	const provider = discover(config);
	const entry = { at: now, provider };
	cachedProviders.set(key, entry);
	// A failed lookup must not be remembered.
	provider.catch(() => {
		if (cachedProviders.get(key) === entry) cachedProviders.delete(key);
	});
	return provider;
}

export const resetOidcCache = () => {
	cachedProviders.clear();
};

// --- Logins in progress --------------------------------------------------------

type PendingLogin = {
	// The provider it was started with. Only that provider's callback can finish it.
	provider: string;
	nonce: string;
	verifier: string;
	binding: string;
	invite: string | null;
	next: string | null;
	// Set when a signed-in person is adding this provider to their account. It lives
	// here, on the server, so nothing in the address can change who it applies to.
	link: LinkTarget | null;
	expiresAt: number;
};

export type LinkTarget = { userId: string; sessionId: string };

// In memory, like the rate limits: a restart only abandons logins in progress.
const pending = new Map<string, PendingLogin>();

function prunePending(now: number) {
	for (const [state, login] of pending) {
		if (login.expiresAt <= now) pending.delete(state);
	}
	for (const state of pending.keys()) {
		if (pending.size < MAX_PENDING_LOGINS) break;
		pending.delete(state);
	}
}

const constantTimeEqual = (a: string, b: string) => {
	const x = new TextEncoder().encode(a);
	const y = new TextEncoder().encode(b);
	if (x.length !== y.length) return false;
	let diff = 0;
	for (let i = 0; i < x.length; i++) {
		diff |= (x[i] as number) ^ (y[i] as number);
	}
	return diff === 0;
};

// Removing the entry is what makes a state single-use. Only the browser that
// started the login may use it up: anyone else who has seen the state in an address
// can't cancel the real person's login by presenting it.
function takePending(state: string, binding: string | undefined) {
	const login = pending.get(state);
	if (!login || !binding || !constantTimeEqual(login.binding, binding)) {
		return null;
	}
	pending.delete(state);
	return login.expiresAt > Date.now() ? login : null;
}

export async function beginOidcLogin(
	config: OidcConfig,
	options: {
		invite: string | null;
		next: string | null;
		link?: LinkTarget;
	},
) {
	const { as } = await providerFor(config);

	const state = oauth.generateRandomState();
	const nonce = oauth.generateRandomNonce();
	const verifier = oauth.generateRandomCodeVerifier();
	const binding = oauth.generateRandomState();

	const now = Date.now();
	if (pending.size >= MAX_PENDING_LOGINS) prunePending(now);
	pending.set(state, {
		provider: config.id,
		nonce,
		verifier,
		binding,
		invite: options.invite,
		next: options.next,
		link: options.link ?? null,
		expiresAt: now + LOGIN_LIFETIME_MS,
	});

	const url = new URL(as.authorization_endpoint as string);
	url.searchParams.set("client_id", config.clientId);
	url.searchParams.set("redirect_uri", config.redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", "openid email profile");
	url.searchParams.set("state", state);
	url.searchParams.set("nonce", nonce);
	url.searchParams.set(
		"code_challenge",
		await oauth.calculatePKCECodeChallenge(verifier),
	);
	url.searchParams.set("code_challenge_method", "S256");

	return { url: url.href, binding, state };
}

export type OidcClaims = {
	sub: string;
	email: string | null;
	emailVerified: boolean;
	name: string | null;
	preferredUsername: string | null;
};

export type OidcOutcome =
	| {
			ok: true;
			claims: OidcClaims;
			invite: string | null;
			next: string | null;
			link: LinkTarget | null;
	  }
	| {
			ok: false;
			invite: string | null;
			link: LinkTarget | null;
			error: "failed" | "cancelled";
	  };

const asString = (value: unknown) =>
	typeof value === "string" && value.trim() ? value.trim() : null;

// Handles what the provider sent back. Checks the state, which is only good once and
// only for the browser that started the login, trades the code for tokens, and then
// validates the ID token: signature against the provider's keys, issuer, audience,
// expiry and nonce.
export async function finishOidcLogin(
	config: OidcConfig,
	params: URLSearchParams,
	binding: string | undefined,
): Promise<OidcOutcome> {
	const state = params.get("state");
	const taken = state ? takePending(state, binding) : null;
	const login = taken?.provider === config.id ? taken : null;
	if (!login) return { ok: false, invite: null, link: null, error: "failed" };
	const fail = (error: "failed" | "cancelled" = "failed"): OidcOutcome => ({
		ok: false,
		invite: login.invite,
		link: login.link,
		error,
	});

	if (params.get("error") === "access_denied") return fail("cancelled");

	try {
		const { as, keys } = await providerFor(config);
		const client: oauth.Client = {
			client_id: config.clientId,
			[oauth.clockSkew]: CLOCK_SKEW_SECONDS,
		};
		// Providers differ in how they want the secret sent.
		const methods = as.token_endpoint_auth_methods_supported;
		const clientAuth =
			methods &&
			!methods.includes("client_secret_basic") &&
			methods.includes("client_secret_post")
				? oauth.ClientSecretPost(config.clientSecret)
				: oauth.ClientSecretBasic(config.clientSecret);

		const callback = oauth.validateAuthResponse(
			as,
			client,
			params,
			state as string,
		);
		const response = await oauth.authorizationCodeGrantRequest(
			as,
			client,
			clientAuth,
			callback,
			config.redirectUri,
			login.verifier,
			requestOptions(config),
		);
		const tokens = await oauth.processAuthorizationCodeResponse(
			as,
			client,
			response,
			{ expectedNonce: login.nonce, requireIdToken: true },
		);

		// The library checks the token's claims but not its signature, so that's done
		// here against the provider's published keys.
		const supported = as.id_token_signing_alg_values_supported ?? ["RS256"];
		const algorithms = supported.filter((a) => SIGNING_ALGORITHMS.includes(a));
		const { payload } = await jwtVerify(tokens.id_token as string, keys, {
			issuer: as.issuer,
			audience: config.clientId,
			algorithms: algorithms.length > 0 ? algorithms : ["RS256"],
			clockTolerance: CLOCK_SKEW_SECONDS,
			requiredClaims: ["exp", "iat", "sub"],
		});
		const claims = readClaims(payload);
		if (!claims || payload.nonce !== login.nonce) return fail();
		return {
			ok: true,
			claims,
			invite: login.invite,
			next: login.next,
			link: login.link,
		};
	} catch (error) {
		// The provider's own error code helps whoever set this up, and holds no secret.
		const code =
			error instanceof oauth.ResponseBodyError ? ` (${error.error})` : "";
		utils.logger.warn(
			`OpenID Connect sign-in failed: ${error instanceof Error ? error.message : String(error)}${code}`,
		);
		return fail();
	}
}

const emailSchema = v.pipe(v.string(), v.maxLength(254), v.email());

// A missing email is fine, a malformed one means the token can't be trusted.
function readEmail(value: unknown): string | null | undefined {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string" || hasControlCharacter(value)) {
		return undefined;
	}
	const email = value.trim().toLowerCase();
	if (!email) return null;
	return v.is(emailSchema, email) ? email : undefined;
}

function readClaims(payload: JWTPayload): OidcClaims | null {
	const sub = asString(payload.sub);
	if (!sub || sub.length > 255) return null;
	const email = readEmail(payload.email);
	if (email === undefined) return null;
	return {
		sub,
		email,
		// Only a real boolean counts. A provider that doesn't say gets no trust.
		emailVerified: payload.email_verified === true,
		name: asString(payload.name),
		preferredUsername: asString(payload.preferred_username),
	};
}
