import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { router } = await import("../src/router");
const { rateLimitKey } = await import("../src/lib/client-ip");
const { mcpResponse } = await import("../src/lib/mcp");
const { uploadAttachment } = await import("../src/lib/attachments");

const auth = new Auth();

const clientFor = (address: string, headers?: Record<string, string>) =>
	createRouterClient(router, {
		context: { headers: new Headers(headers), ip: rateLimitKey(address) },
	});

const codeOf = (call: Promise<unknown>) =>
	call.then(
		() => "OK",
		(error: { code?: string }) => error.code,
	);

const BOGUS_TOKEN = "x".repeat(43);

describe("token previews", () => {
	test("two addresses in one /64 share the password reset preview limit", async () => {
		const first = clientFor("2001:db8:116:1::1");
		const second = clientFor("2001:db8:116:1:aaaa:bbbb:cccc:dddd");
		for (let i = 0; i < 30; i++) {
			expect(
				await codeOf(first.auth.previewPasswordReset({ token: BOGUS_TOKEN })),
			).toBe("NOT_FOUND");
			expect(
				await codeOf(second.auth.previewPasswordReset({ token: BOGUS_TOKEN })),
			).toBe("NOT_FOUND");
		}
		expect(
			await codeOf(second.auth.previewPasswordReset({ token: BOGUS_TOKEN })),
		).toBe("TOO_MANY_REQUESTS");

		// The next /64 over has its own budget.
		const neighbour = clientFor("2001:db8:116:2::1");
		expect(
			await codeOf(neighbour.auth.previewPasswordReset({ token: BOGUS_TOKEN })),
		).toBe("NOT_FOUND");
	});

	test("invite previews are limited", async () => {
		const client = clientFor("198.18.116.1");
		for (let i = 0; i < 60; i++) {
			expect(
				await codeOf(client.workspaceInvites.preview({ token: BOGUS_TOKEN })),
			).toBe("NOT_FOUND");
		}
		expect(
			await codeOf(client.workspaceInvites.preview({ token: BOGUS_TOKEN })),
		).toBe("TOO_MANY_REQUESTS");
	});

	test("refuse tokens far longer than a real one", async () => {
		const client = clientFor("198.18.116.2");
		const token = "x".repeat(10_000);
		expect(await codeOf(client.auth.previewPasswordReset({ token }))).toBe(
			"BAD_REQUEST",
		);
		expect(await codeOf(client.workspaceInvites.preview({ token }))).toBe(
			"BAD_REQUEST",
		);
		expect(
			await codeOf(
				client.auth.resetPassword({ token, newPassword: "a-new-password-1" }),
			),
		).toBe("BAD_REQUEST");
	});
});

test("accepting invites is limited", async () => {
	const { session } = await auth.signUp(
		"rate-accept@example.test",
		"Accepter",
		"rate-accept",
		"correct-horse-battery",
	);
	const client = clientFor("198.18.116.3", {
		cookie: `auth_session=${session.authSessionToken}`,
	});
	for (let i = 0; i < 20; i++) {
		expect(
			await codeOf(client.workspaceInvites.accept({ token: BOGUS_TOKEN })),
		).toBe("NOT_FOUND");
	}
	expect(
		await codeOf(client.workspaceInvites.accept({ token: BOGUS_TOKEN })),
	).toBe("TOO_MANY_REQUESTS");
});

test("/mcp answers 429 past its limit", async () => {
	const ip = rateLimitKey("2001:db8:116:3::1");
	const call = () =>
		mcpResponse(new Request("http://smelp.test/mcp", { method: "POST" }), ip);
	for (let i = 0; i < 300; i++) expect((await call()).status).toBe(401);
	const refused = await call();
	expect(refused.status).toBe(429);
	expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
	expect(refused.headers.get("access-control-allow-origin")).toBe("*");
});

test("attachment uploads answer 429 past their limit", async () => {
	const ip = "198.18.116.4";
	const call = () =>
		uploadAttachment(
			new Request("http://localhost/api/attachments?issueId=x", {
				method: "POST",
			}),
			ip,
		);
	for (let i = 0; i < 120; i++) expect((await call()).status).toBe(403);
	const refused = await call();
	expect(refused.status).toBe(429);
	expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
});
