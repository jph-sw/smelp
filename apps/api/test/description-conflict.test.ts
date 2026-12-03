import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { router } = await import("../src/router");

const auth = new Auth();
const WORKSPACE = "description_conflict_tests";
const PROJECT = "DCF";

const clientFor = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.9" } });

let client: ReturnType<typeof clientFor>;
let stateId: string;

beforeAll(async () => {
	const { session } = await auth.signUp(
		"description-conflict@example.test",
		"Editor",
		"description-conflict",
		"correct-horse-battery",
	);
	client = clientFor(
		new Headers({ cookie: `auth_session=${session.authSessionToken}` }),
	);
	await client.workspace.create({ name: "Description conflict tests" });
	await client.project.create({
		id: PROJECT,
		name: "Conflicts",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	const [state] = await client.states.find({ projectId: PROJECT });
	if (!state) throw new Error("The project has no states");
	stateId = state.id;
});

const create = (description: string) =>
	client.issue.create({
		title: "Shared",
		description,
		state: stateId,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});

describe("a description edit based on old text", () => {
	test("is refused with the current text, and the current text stays", async () => {
		const item = await create("Original");
		await client.issue.update({ id: item.id, description: "Theirs" });

		const refused = client.issue.update({
			id: item.id,
			description: "Mine",
			baseDescription: "Original",
		});
		await expect(refused).rejects.toMatchObject({
			code: "CONFLICT",
			data: { description: "Theirs" },
		});
		expect((await client.issue.find({ issueId: item.id })).description).toBe(
			"Theirs",
		);
	});

	test("saves when the base still matches", async () => {
		const item = await create("Original");
		const saved = await client.issue.update({
			id: item.id,
			description: "Mine",
			baseDescription: "Original",
		});
		expect(saved.description).toBe("Mine");
	});

	test("saves over newer text once it is based on that text", async () => {
		const item = await create("Original");
		await client.issue.update({ id: item.id, description: "Theirs" });
		const saved = await client.issue.update({
			id: item.id,
			description: "Mine",
			baseDescription: "Theirs",
		});
		expect(saved.description).toBe("Mine");
	});

	test("isn't a conflict when both wrote the same text", async () => {
		const item = await create("Original");
		await client.issue.update({ id: item.id, description: "Same" });
		const saved = await client.issue.update({
			id: item.id,
			description: "Same",
			baseDescription: "Original",
		});
		expect(saved.description).toBe("Same");
	});

	test("without a base, saves as before", async () => {
		const item = await create("Original");
		await client.issue.update({ id: item.id, description: "Theirs" });
		const saved = await client.issue.update({
			id: item.id,
			description: "Mine",
		});
		expect(saved.description).toBe("Mine");
	});
});
