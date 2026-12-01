import { afterEach, describe, expect, test } from "bun:test";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { handler } = await import("../src/router");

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
