import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createApi } from "../src/api";
import { browserLogin } from "../src/oauth";

type Server = ReturnType<typeof Bun.serve>;
let server: Server | undefined;
afterEach(() => server?.stop(true));

// Stands in for smelp's OAuth endpoints and /rpc, with tokens it hands out itself.
function fakeSmelp() {
	const state = {
		registered: [] as { redirect_uris: string[] }[],
		codes: new Map<string, string>(),
		access: "smelp_first",
		refresh: "smelpr_first",
		refreshes: 0,
		rpcAuth: [] as string[],
	};
	server = Bun.serve({
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			if (url.pathname === "/oauth/register") {
				state.registered.push(
					(await request.json()) as { redirect_uris: string[] },
				);
				return Response.json({ client_id: "client-1" }, { status: 201 });
			}
			if (url.pathname === "/oauth/token") {
				const form = new URLSearchParams(await request.text());
				if (form.get("grant_type") === "authorization_code") {
					const challenge = state.codes.get(form.get("code") ?? "");
					const verifier = form.get("code_verifier") ?? "";
					const ok =
						challenge ===
						createHash("sha256").update(verifier).digest("base64url");
					if (!ok)
						return Response.json({ error: "invalid_grant" }, { status: 400 });
				} else if (form.get("refresh_token") !== state.refresh) {
					return Response.json({ error: "invalid_grant" }, { status: 400 });
				} else {
					state.refreshes++;
					state.access = `smelp_renewed${state.refreshes}`;
					state.refresh = `smelpr_renewed${state.refreshes}`;
				}
				return Response.json({
					access_token: state.access,
					refresh_token: state.refresh,
					token_type: "Bearer",
					expires_in: 3600,
				});
			}
			if (url.pathname.startsWith("/rpc")) {
				const auth = request.headers.get("authorization") ?? "";
				state.rpcAuth.push(auth);
				if (auth !== `Bearer ${state.access}`) {
					return Response.json(
						{
							json: {
								defined: false,
								code: "UNAUTHORIZED",
								status: 401,
								message: "Unauthorized",
							},
						},
						{ status: 401 },
					);
				}
				return Response.json({ json: { user: { displayName: "vera" } } });
			}
			return new Response("Not found", { status: 404 });
		},
	});
	return { state, url: `http://localhost:${server.port}` };
}

// Plays the browser: smelp approves and sends it to the CLI's redirect with a code.
function approvingBrowser(state: ReturnType<typeof fakeSmelp>["state"]) {
	return (href: string) => {
		const params = new URL(href).searchParams;
		state.codes.set("the-code", params.get("code_challenge") ?? "");
		const back = new URL(params.get("redirect_uri") ?? "");
		back.searchParams.set("code", "the-code");
		back.searchParams.set("state", params.get("state") ?? "");
		void fetch(back);
	};
}

describe("browser login", () => {
	test("registers a loopback client and exchanges the code with PKCE", async () => {
		const { state, url } = fakeSmelp();
		const tokens = await browserLogin(url, {
			openUrl: approvingBrowser(state),
			out: () => {},
		});
		expect(tokens).toEqual({
			token: "smelp_first",
			refreshToken: "smelpr_first",
			clientId: "client-1",
		});
		expect(state.registered[0]?.redirect_uris[0]).toMatch(
			/^http:\/\/127\.0\.0\.1:\d+\/callback$/,
		);
	});

	test("reports a refusal from the browser", async () => {
		const { url } = fakeSmelp();
		const login = browserLogin(url, {
			openUrl: (href) => {
				const params = new URL(href).searchParams;
				const back = new URL(params.get("redirect_uri") ?? "");
				back.searchParams.set("error", "access_denied");
				back.searchParams.set("state", params.get("state") ?? "");
				void fetch(back);
			},
			out: () => {},
		});
		await expect(login).rejects.toThrow("access_denied");
	});

	test("ignores a callback from another attempt", async () => {
		const { url } = fakeSmelp();
		const login = browserLogin(url, {
			openUrl: (href) => {
				const back = new URL(
					new URL(href).searchParams.get("redirect_uri") ?? "",
				);
				back.searchParams.set("code", "stolen");
				back.searchParams.set("state", "wrong");
				void fetch(back);
			},
			out: () => {},
			timeoutMs: 200,
		});
		await expect(login).rejects.toThrow("Gave up waiting");
	});
});

describe("token refresh", () => {
	test("renews an expired access token once, for calls running together", async () => {
		const { state, url } = fakeSmelp();
		state.access = "smelp_current";
		state.refresh = "smelpr_first";
		const saved: unknown[] = [];
		const api = createApi(
			{
				url,
				token: "smelp_expired",
				refreshToken: "smelpr_first",
				clientId: "client-1",
			},
			{ onRefresh: async (config) => saved.push(config) },
		);
		const results = await Promise.all([api.auth.me(), api.auth.me()]);
		expect(results.map((r) => r.user.displayName)).toEqual(["vera", "vera"]);
		expect(state.refreshes).toBe(1);
		expect(saved).toEqual([
			{
				url,
				token: "smelp_renewed1",
				refreshToken: "smelpr_renewed1",
				clientId: "client-1",
			},
		]);
		await api.auth.me();
		expect(state.rpcAuth.at(-1)).toBe("Bearer smelp_renewed1");
	});

	test("an API token without a refresh token just fails", async () => {
		const { state, url } = fakeSmelp();
		const api = createApi({ url, token: "smelp_revoked" });
		await expect(api.auth.me()).rejects.toThrow();
		expect(state.refreshes).toBe(0);
	});
});
