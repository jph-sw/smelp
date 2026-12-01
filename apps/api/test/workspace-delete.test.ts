import { afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB, Utils } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();
const Logger = Object.getPrototypeOf(new Utils().logger);

const WORKSPACE = "doomed";
const PROJECT = "DOOM";

let owner: Awaited<ReturnType<typeof createUser>>;

async function createUser(name: string) {
	const { session, user } = await auth.signUp(
		`${name}@example.test`,
		name,
		name,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.12" },
		}),
	};
}

async function count(query: Promise<{ count: number }[]>) {
	return (await query)[0]?.count;
}

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore();
});

beforeAll(async () => {
	owner = await createUser("workspace-delete-owner");
	await owner.client.workspace.create({ name: "Doomed" });
	await owner.client.project.create({
		id: PROJECT,
		name: "Doomed project",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	const [state] = await owner.client.states.find({ projectId: PROJECT });
	if (!state) throw new Error("Expected a state");
	const issue = await owner.client.issue.create({
		title: "Goes with the workspace",
		description: "",
		projectId: PROJECT,
		state: state.id,
		workspaceId: WORKSPACE,
	});
	await owner.client.comments.create({ issueId: issue.id, body: "Bye" });
});

test("deleting a workspace removes it and its projects without logging an error", async () => {
	const error = spyOn(Logger, "error");
	const fatal = spyOn(Logger, "fatal");
	spies.push(error, fatal);

	expect(
		await owner.client.workspace.delete({ workspaceId: WORKSPACE }),
	).toEqual({ success: true });
	// Listeners write after the call returns, so give them a moment to fail.
	await Bun.sleep(100);

	expect(error).not.toHaveBeenCalled();
	expect(fatal).not.toHaveBeenCalled();
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM workspace WHERE id = ${WORKSPACE}`,
		),
	).toBe(0);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM auth_space WHERE id IN (${WORKSPACE}, ${PROJECT})`,
		),
	).toBe(0);
	expect(
		await count(
			sql`SELECT COUNT(*) AS count FROM activity_logs WHERE workspaceId = ${WORKSPACE}`,
		),
	).toBe(0);
});
