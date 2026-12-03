import { createHash, randomBytes } from "node:crypto";

export type OAuthTokens = {
	token: string;
	refreshToken: string;
	clientId: string;
};

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type BrowserLoginOptions = {
	openUrl: (url: string) => void;
	out: (text: string) => void;
	fetch?: Fetch;
	timeoutMs?: number;
};

const CLIENT_NAME = "smelp CLI";
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

const PAGE = (message: string) =>
	new Response(
		`<!doctype html><meta charset="utf-8"><title>smelp CLI</title><body style="font-family:system-ui;padding:2rem"><p>${message}</p></body>`,
		{ headers: { "content-type": "text/html; charset=utf-8" } },
	);

async function oauthJson(response: Response, what: string) {
	const body = (await response.json().catch(() => null)) as Record<
		string,
		unknown
	> | null;
	if (!response.ok || !body) {
		const reason =
			typeof body?.error_description === "string"
				? body.error_description
				: `HTTP ${response.status}`;
		throw new Error(`smelp refused to ${what}: ${reason}`);
	}
	return body;
}

function tokensFrom(body: Record<string, unknown>, clientId: string) {
	if (
		typeof body.access_token !== "string" ||
		typeof body.refresh_token !== "string"
	) {
		throw new Error("smelp answered the token request without tokens");
	}
	return {
		token: body.access_token,
		refreshToken: body.refresh_token,
		clientId,
	};
}

async function requestTokens(
	url: string,
	fields: Record<string, string>,
	fetchImpl: Fetch,
	what: string,
) {
	const response = await fetchImpl(`${url}/oauth/token`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(fields).toString(),
	});
	return oauthJson(response, what);
}

export async function refreshTokens(
	url: string,
	{ clientId, refreshToken }: Omit<OAuthTokens, "token">,
	fetchImpl: Fetch = fetch,
): Promise<OAuthTokens> {
	const body = await requestTokens(
		url,
		{
			grant_type: "refresh_token",
			client_id: clientId,
			refresh_token: refreshToken,
		},
		fetchImpl,
		"refresh the sign-in",
	);
	return tokensFrom(body, clientId);
}

/*
  The authorization-code flow with PKCE that /mcp clients use (RFC 8252): a
  loopback server on a free port catches the redirect. The server matches
  redirect URIs exactly, so each login registers a client for its own port.
*/
export async function browserLogin(
	url: string,
	{
		openUrl,
		out,
		fetch: fetchImpl = fetch,
		timeoutMs = LOGIN_TIMEOUT_MS,
	}: BrowserLoginOptions,
): Promise<OAuthTokens> {
	const state = randomBytes(16).toString("base64url");
	const verifier = randomBytes(32).toString("base64url");
	const challenge = createHash("sha256").update(verifier).digest("base64url");

	let settle!: {
		resolve: (code: string) => void;
		reject: (error: Error) => void;
	};
	const callback = new Promise<string>((resolve, reject) => {
		settle = { resolve, reject };
	});
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const params = new URL(request.url).searchParams;
			if (new URL(request.url).pathname !== "/callback") {
				return new Response("Not found", { status: 404 });
			}
			if (params.get("state") !== state) {
				return PAGE("This sign-in link is from another attempt. Try again.");
			}
			const code = params.get("code");
			if (!code) {
				const reason =
					params.get("error_description") ?? params.get("error") ?? "no code";
				settle.reject(new Error(`Sign-in was refused: ${reason}`));
				return PAGE("Sign-in was refused. You can close this tab.");
			}
			settle.resolve(code);
			return PAGE("Signed in to the smelp CLI. You can close this tab.");
		},
	});
	const timer = setTimeout(
		() => settle.reject(new Error("Gave up waiting for the browser sign-in.")),
		timeoutMs,
	);

	try {
		const redirectUri = `http://127.0.0.1:${server.port}/callback`;
		const registered = await oauthJson(
			await fetchImpl(`${url}/oauth/register`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_name: CLIENT_NAME,
					redirect_uris: [redirectUri],
					token_endpoint_auth_method: "none",
					grant_types: ["authorization_code", "refresh_token"],
					response_types: ["code"],
				}),
			}),
			"register the CLI",
		);
		if (typeof registered.client_id !== "string") {
			throw new Error("smelp registered the CLI without a client_id");
		}
		const clientId = registered.client_id;

		const authorize = new URL(`${url}/oauth/authorize`);
		for (const [name, value] of Object.entries({
			response_type: "code",
			client_id: clientId,
			redirect_uri: redirectUri,
			code_challenge: challenge,
			code_challenge_method: "S256",
			state,
		})) {
			authorize.searchParams.set(name, value);
		}
		out(
			`Opening your browser to sign in. If it doesn't open, visit:\n${authorize.href}`,
		);
		openUrl(authorize.href);

		const code = await callback;
		const body = await requestTokens(
			url,
			{
				grant_type: "authorization_code",
				client_id: clientId,
				code,
				redirect_uri: redirectUri,
				code_verifier: verifier,
			},
			fetchImpl,
			"finish the sign-in",
		);
		return tokensFrom(body, clientId);
	} finally {
		clearTimeout(timer);
		server.stop();
	}
}
