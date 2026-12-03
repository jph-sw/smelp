import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "duplicate_tests";
const PROJECT = "DUP";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`dup-${name}-${userCount}@example.test`,
		name,
		`dup-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.14" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
let guest: User;
let states: { id: string; isDefault: number | boolean }[];

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	guest = await createUser("guest");

	await admin.client.workspace.create({ name: "Duplicate tests" });
	await admin.client.project.create({
		id: PROJECT,
		name: "Duplicates",
		description: "",
		access: "public",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	states = await admin.client.states.find({ projectId: PROJECT });
	for (const user of [member, guest]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(PROJECT, member.id, "member");
	await addMember(PROJECT, guest.id, "guest");
});

describe("duplicating a work item", () => {
	test("copies what describes the work into a new key, and logs the original", async () => {
		const defaultState = states.find((state) => state.isDefault);
		const otherState = states.find((state) => !state.isDefault);
		if (!defaultState || !otherState) throw new Error("Missing states");

		const parent = await member.client.issue.create({
			title: "Epic",
			description: "",
			state: defaultState.id,
			type: "epic",
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		});
		const module = await admin.client.modules.create({
			projectId: PROJECT,
			name: "Checkout",
		});
		const cycle = await admin.client.cycles.create({
			projectId: PROJECT,
			name: "Sprint",
			startDate: "2026-12-01",
			endDate: "2026-12-14",
		});
		const label = await admin.client.labels.create({
			projectId: PROJECT,
			name: "frontend",
			color: "#336699",
		});
		const original = await member.client.issue.create({
			title: "Fix the checkout button",
			description: "It does **nothing** on Safari.",
			state: otherState.id,
			type: "bug",
			priority: "high",
			assignee: member.id,
			parentId: parent.id,
			moduleId: module.id,
			cycleId: cycle.id,
			dueDate: "2026-12-20",
			estimate: 3,
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		});
		await member.client.issue.setLabels({
			id: original.id,
			labelIds: [label.id],
		});
		await member.client.issue.create({
			title: "A sub-item",
			description: "",
			state: defaultState.id,
			parentId: original.id,
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		});

		const copy = await member.client.issue.duplicate({ id: original.id });
		expect(copy.id).not.toBe(original.id);
		expect(copy).toMatchObject({
			title: "Copy of Fix the checkout button",
			description: "It does **nothing** on Safari.",
			type: "bug",
			priority: "high",
			parentId: parent.id,
			moduleId: module.id,
			estimate: 3,
			state: defaultState.id,
			assignee: null,
			cycleId: null,
			dueDate: null,
			projectId: PROJECT,
		});

		const found = await guest.client.issue.find({ issueId: copy.id });
		expect(found.labelIds).toEqual([label.id]);
		expect(
			await member.client.issues.findChildren({ issueId: copy.id }),
		).toEqual([]);

		await eventBus.drain();
		const activity = await guest.client.activity.findForIssue({
			issueId: copy.id,
		});
		expect(activity[0]).toMatchObject({
			action: "created",
			field: "duplicate",
			relatedId: original.id,
		});
		expect(
			activity.find((entry) => entry.action === "issue.label_added"),
		).toMatchObject({ newValue: "frontend" });
	});

	test("keeps a long title within the limit", async () => {
		const original = await member.client.issue.create({
			title: "x".repeat(120),
			description: "",
			state: states[0]?.id ?? "",
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		});
		const copy = await member.client.issue.duplicate({ id: original.id });
		expect(copy.title).toHaveLength(120);
		expect(copy.title.startsWith("Copy of x")).toBe(true);
	});

	test("needs write access to the project", async () => {
		const original = await member.client.issue.create({
			title: "Read only",
			description: "",
			state: states[0]?.id ?? "",
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		});
		await expectCode(
			guest.client.issue.duplicate({ id: original.id }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.issue.duplicate({ id: "DUP-9999" }),
			"NOT_FOUND",
		);
	});
});
