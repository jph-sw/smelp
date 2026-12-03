import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { router } = await import("../src/router");

const auth = new Auth();
const PASSWORD = "a-signin-password-1";

const client = () =>
	createRouterClient(router, {
		context: { headers: new Headers(), ip: "198.18.1.1" },
	});

describe("sign in", () => {
	test("accepts the email with capitals and surrounding spaces", async () => {
		await auth.signUp("casey@example.test", "Casey", "casey", PASSWORD);

		const result = await client().auth.signIn({
			email: "  Casey@Example.TEST ",
			password: PASSWORD,
		});

		expect(result.user?.email).toBe("casey@example.test");
	});
});
