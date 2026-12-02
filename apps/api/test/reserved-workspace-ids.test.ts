import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import { createRouterClient, ORPCError } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { Utils } = await import("@smelp/db");
const { router } = await import("../src/router");
const { RESERVED_WORKSPACE_IDS } = await import("../src/routes/workspace");

const auth = new Auth();
const utils = new Utils();

const { session } = await auth.signUp(
	"reserved-slugs@example.test",
	"reserved-slugs",
	"reserved-slugs",
	"correct-horse-battery",
);
const client = createRouterClient(router, {
	context: {
		headers: new Headers({
			cookie: `auth_session=${session.authSessionToken}`,
		}),
		ip: "198.51.100.30",
	},
});

async function createError(name: string) {
	try {
		await client.workspace.create({ name });
	} catch (error) {
		return error;
	}
	return undefined;
}

describe("creating a workspace", () => {
	test.each([
		"oauth",
		"mcp",
		"assets",
		"verify_email",
		"Verify Email",
		"verify-email",
		"forgot-password",
		"reset-password",
		"create-workspace",
	])("named %p is refused", async (name) => {
		const error = await createError(name);
		expect(error).toBeInstanceOf(ORPCError);
		expect((error as ORPCError<string, unknown>).code).toBe("BAD_REQUEST");
	});

	test("with a free name still works", async () => {
		expect(await createError("Oauth Team")).toBeUndefined();
	});
});

// The first segment of every route the web app has at the top level, so a new
// route can't ship without being reserved.
function webTopLevelSegments(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		if (entry.name.startsWith("(") && entry.isDirectory()) {
			return webTopLevelSegments(path.join(directory, entry.name));
		}
		const segment = entry.name.replace(/\.tsx?$/, "").split(".")[0] ?? "";
		if (["", "index", "route"].includes(segment)) return [];
		if (segment.startsWith("$") || segment.startsWith("_")) return [];
		return [segment];
	});
}

test("every top-level web route is reserved", () => {
	const routes = path.resolve(import.meta.dir, "../../web/src/routes");
	const segments = webTopLevelSegments(routes);
	expect(segments).toContain("oauth");
	for (const segment of segments) {
		expect(RESERVED_WORKSPACE_IDS).toContain(utils.toSlug(segment));
	}
});

test("every top-level server path is reserved", () => {
	for (const segment of ["api", "assets", "mcp", "oauth", "rpc"]) {
		expect(RESERVED_WORKSPACE_IDS).toContain(segment);
	}
});
