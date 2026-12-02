import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "key_tests";

const { session, user } = await auth.signUp(
	"project-keys@example.test",
	"project-keys",
	"project-keys",
	"correct-horse-battery",
);
const client = createRouterClient(router, {
	context: {
		headers: new Headers({
			cookie: `auth_session=${session.authSessionToken}`,
		}),
		ip: "198.51.100.40",
	},
});

const createProject = (id: string, workspaceId = WORKSPACE) =>
	client.project.create({
		id,
		name: `Project ${id}`,
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId,
	});

// A project from before keys were checked, written the way createProject wrote it.
async function insertLegacyProject(id: string) {
	const now = Date.now();
	await sql.begin(async (tx) => {
		await tx`INSERT INTO auth_space ${tx({ id, name: id, ownerId: user.id, createdAt: now, updatedAt: now })}`;
		await tx`INSERT INTO auth_space_member ${tx({ id: crypto.randomUUID(), spaceId: id, userId: user.id, role: "admin", createdAt: now })}`;
		await tx`INSERT INTO project ${tx({
			id,
			name: id,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
			spaceId: id,
			createdBy: user.id,
			createdAt: now,
			updatedAt: now,
		})}`;
		await tx`INSERT INTO project_counter ${tx({ projectId: id, lastNumber: 0 })}`;
	});
}

beforeAll(async () => {
	await client.workspace.create({ name: "Key tests" });
});

describe("creating a project", () => {
	test.each([
		"ab/c",
		"ab",
		"Ab",
		"a b",
		"A B",
		"x?",
		"..",
		"A",
		"ABCDEF",
		"1AB",
		"AB-1",
		"ÄB",
	])("with the key %p is refused", async (id) => {
		await expect(createProject(id)).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
	});

	test.each(["AB", "WEB2", "Q1234"])("with the key %p works", async (id) => {
		const project = await createProject(id);
		expect(project.id).toBe(id);
	});

	test("with a key another project has is a conflict", async () => {
		await createProject("TAKEN");
		await expect(createProject("TAKEN")).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});
});

describe("workspace slugs and project keys", () => {
	test("a workspace core and a project CORE coexist, made in either order", async () => {
		const workspace = await client.workspace.create({ name: "Core" });
		expect(workspace.id).toBe("core");
		const project = await createProject("CORE", workspace.id);
		expect(project.spaceId).toBe("CORE");

		await createProject("DOCS");
		const docs = await client.workspace.create({ name: "Docs" });
		expect(docs.id).toBe("docs");
	});

	test("a new workspace gets its own space when a legacy lowercase key holds its slug", async () => {
		await insertLegacyProject("ops");

		const workspace = await client.workspace.create({ name: "Ops" });
		expect(workspace.id).toBe("ops");
		expect(workspace.spaceId).not.toBe("ops");

		// The creator is the new workspace's admin, so they can make projects in it.
		await createProject("OPS", workspace.id);

		// The legacy project keeps its own space and members.
		const legacy = await client.project.find({ projectId: "ops" });
		expect(legacy.spaceId).toBe("ops");
		const members = await sql`
			SELECT spaceId FROM auth_space_member WHERE userId = ${user.id} AND spaceId IN (${"ops"}, ${workspace.spaceId})
		`;
		expect(members).toHaveLength(2);
	});

	test("a second workspace with a taken slug is still a conflict", async () => {
		await insertLegacyProject("dup");
		await client.workspace.create({ name: "Dup" });
		await expect(
			client.workspace.create({ name: "Dup" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});
});

describe("legacy keys", () => {
	test("still open, and their board background URL is encoded", async () => {
		await insertLegacyProject("a/b");
		const project = await client.project.setBackground({
			projectId: "a/b",
			image: Buffer.from([
				0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
			]).toString("base64"),
		});
		expect(project.backgroundImage).toMatch(
			/^\/api\/project-backgrounds\/a%2Fb\?v=\d+$/,
		);
	});
});
