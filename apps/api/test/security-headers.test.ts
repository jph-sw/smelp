import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { handler } = await import("../src/router");
const { mcpResponse } = await import("../src/lib/mcp");
const { oauthRoutes } = await import("../src/lib/oauth");
const { createWebAppHandler } = await import("../src/lib/web-app");
const { withSecurityHeaders } = await import("../src/lib/security-headers");

const original = process.env.SECURE_COOKIES;
afterEach(() => {
	if (original === undefined) delete process.env.SECURE_COOKIES;
	else process.env.SECURE_COOKIES = original;
});

async function rpc(path: string) {
	const request = new Request(`http://localhost/rpc/${path}`, {
		method: "POST",
		headers: { "content-type": "application/json", "x-csrf-token": "orpc" },
		body: JSON.stringify({ json: {} }),
	});
	const { matched, response } = await handler.handle(request, {
		prefix: "/rpc",
		context: { headers: request.headers, ip: "198.18.11.1" },
	});
	if (!matched || !response) throw new Error(`No procedure matched ${path}`);
	return response;
}

describe("/rpc response headers", () => {
	test("forbid caching and sniffing on success and error", async () => {
		for (const [path, status] of [
			["auth/signInOptions", 200],
			["auth/me", 401],
		] as const) {
			const response = await rpc(path);
			expect(response.status).toBe(status);
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		}
	});

	test("send HSTS only with secure cookies", async () => {
		process.env.SECURE_COOKIES = "true";
		expect(
			(await rpc("auth/signInOptions")).headers.get(
				"strict-transport-security",
			),
		).toBe("max-age=31536000");

		process.env.SECURE_COOKIES = "false";
		expect(
			(await rpc("auth/signInOptions")).headers.has(
				"strict-transport-security",
			),
		).toBe(false);
	});
});

describe("responses outside /rpc", () => {
	const dist = mkdtempSync(path.join(tmpdir(), "smelp-headers-"));
	writeFileSync(path.join(dist, "index.html"), "<!doctype html>");
	afterAll(() => rmSync(dist, { recursive: true, force: true }));

	const token = oauthRoutes["/oauth/token"];
	if (!token) throw new Error("Expected the token route");
	const routes = {
		"/mcp": withSecurityHeaders(() =>
			mcpResponse(
				new Request("http://localhost/mcp", { method: "POST" }),
				"198.18.11.2",
			),
		),
		"/oauth/token": withSecurityHeaders(() =>
			token(
				new Request("http://localhost/oauth/token", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: "grant_type=authorization_code&code=wrong",
				}),
				"198.18.11.3",
			),
		),
		"/": async () => {
			const webApp = await createWebAppHandler(dist);
			if (!webApp) throw new Error("Expected the web app");
			return withSecurityHeaders(webApp)(new Request("http://localhost/"));
		},
	};

	test("forbid sniffing and send HSTS with secure cookies", async () => {
		process.env.SECURE_COOKIES = "true";
		for (const respond of Object.values(routes)) {
			const response = await respond();
			expect(response.headers.get("x-content-type-options")).toBe("nosniff");
			expect(response.headers.get("strict-transport-security")).toBe(
				"max-age=31536000",
			);
		}
	});

	test("leave out HSTS without secure cookies", async () => {
		process.env.SECURE_COOKIES = "false";
		for (const respond of Object.values(routes)) {
			const response = await respond();
			expect(response.headers.has("strict-transport-security")).toBe(false);
		}
	});

	test("forbid caching unless the route chose its own", async () => {
		expect((await routes["/mcp"]()).headers.get("cache-control")).toBe(
			"no-store",
		);
		expect((await routes["/oauth/token"]()).headers.get("cache-control")).toBe(
			"no-store",
		);
		expect((await routes["/"]()).headers.get("cache-control")).toBe("no-cache");
	});
});
