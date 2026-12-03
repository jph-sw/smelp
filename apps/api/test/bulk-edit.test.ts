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

const WORKSPACE = "bulk_edit_tests";
const PROJECT = "BLK";
const OTHER_PROJECT = "BLO";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`bulk-${name}-${userCount}@example.test`,
		name,
		`bulk-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.21" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
let guest: User;
const states: Record<string, string[]> = {};

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

async function newItem(title: string, projectId = PROJECT) {
	return member.client.issue.create({
		title,
		description: "",
		state: states[projectId]?.[0] ?? "",
		workspaceId: WORKSPACE,
		projectId,
	});
}

const item = (id: string) => member.client.issue.find({ issueId: id });

async function activity(issueId: string) {
	await eventBus.drain();
	return member.client.activity.findForIssue({ issueId });
}

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	guest = await createUser("guest");

	await admin.client.workspace.create({ name: "Bulk edit tests" });
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		states[id] = (await admin.client.states.find({ projectId: id })).map(
			(state) => state.id,
		);
	}
	for (const user of [member, guest]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(PROJECT, member.id, "member");
	await addMember(PROJECT, guest.id, "guest");
	await addMember(OTHER_PROJECT, member.id, "member");
});

describe("changing many work items at once", () => {
	test("setting three items' cycle changes all three in one call and logs each", async () => {
		const cycle = await admin.client.cycles.create({
			projectId: PROJECT,
			name: "Bulk sprint",
			startDate: "2026-11-20",
			endDate: "2026-12-31",
		});
		const items = [
			await newItem("One"),
			await newItem("Two"),
			await newItem("Three"),
		];
		const ids = items.map((i) => i.id);

		const result = await member.client.issues.bulkUpdate({
			projectId: PROJECT,
			ids,
			cycleId: cycle.id,
		});
		expect(result).toEqual({ updated: 3 });

		for (const id of ids) {
			expect((await item(id)).cycleId).toBe(cycle.id);
			const entries = (await activity(id)).filter((e) => e.field === "cycle");
			expect(entries.map((e) => [e.oldValue, e.newValue])).toEqual([
				[null, "Bulk sprint"],
			]);
		}

		// Sending the same change again changes and logs nothing.
		expect(
			await member.client.issues.bulkUpdate({
				projectId: PROJECT,
				ids,
				cycleId: cycle.id,
			}),
		).toEqual({ updated: 0 });
		const entries = (await activity(ids[0] ?? "")).filter(
			(e) => e.field === "cycle",
		);
		expect(entries).toHaveLength(1);
	});

	test("state, priority, assignee, module and labels change together, only where they differ", async () => {
		const mod = await admin.client.modules.create({
			projectId: PROJECT,
			name: "Bulk module",
		});
		const keep = await admin.client.labels.create({
			projectId: PROJECT,
			name: "keep",
			color: "#aa0000",
		});
		const drop = await admin.client.labels.create({
			projectId: PROJECT,
			name: "drop",
			color: "#00aa00",
		});
		const a = await newItem("A");
		const b = await newItem("B");
		await member.client.issue.setLabels({ id: a.id, labelIds: [drop.id] });
		await member.client.issue.update({ id: b.id, priority: "high" });
		const done = states[PROJECT]?.at(-1) ?? "";

		await member.client.issues.bulkUpdate({
			projectId: PROJECT,
			ids: [a.id, b.id],
			state: done,
			priority: "high",
			assignee: member.id,
			moduleId: mod.id,
			addLabelIds: [keep.id],
			removeLabelIds: [drop.id],
		});

		for (const id of [a.id, b.id]) {
			const found = await item(id);
			expect(found).toMatchObject({
				state: done,
				priority: "high",
				assignee: member.id,
				moduleId: mod.id,
			});
			expect(found.labelIds).toEqual([keep.id]);
		}

		const logOf = async (id: string) =>
			(await activity(id)).map((e) => [
				e.action,
				e.field,
				e.oldValue,
				e.newValue,
			]);
		const bLog = await logOf(b.id);
		// B was high already, so only its own earlier edit logged a priority.
		expect(
			bLog
				.filter(([, field]) => field === "priority")
				.map(([, , o, n]) => [o, n]),
		).toEqual([["none", "high"]]);
		expect(bLog).toContainEqual([
			"issue.updated",
			"module",
			null,
			"Bulk module",
		]);
		expect(bLog).toContainEqual(["issue.label_added", "label", null, "keep"]);
		expect(bLog.some(([action]) => action === "issue.label_removed")).toBe(
			false,
		);
		expect(await logOf(a.id)).toContainEqual([
			"issue.label_removed",
			"label",
			"drop",
			null,
		]);
	});

	test("refuses guests, items or values from another project, and empty changes, changing nothing", async () => {
		const mine = await newItem("Mine");
		const theirs = await newItem("Theirs", OTHER_PROJECT);
		const otherCycle = await admin.client.cycles.create({
			projectId: OTHER_PROJECT,
			name: "Elsewhere",
			startDate: "2026-11-20",
			endDate: "2026-12-31",
		});

		await expectCode(
			guest.client.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [mine.id],
				priority: "urgent",
			}),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [mine.id, theirs.id],
				priority: "urgent",
			}),
			"NOT_FOUND",
		);
		await expectCode(
			member.client.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [mine.id],
				cycleId: otherCycle.id,
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			member.client.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [mine.id],
				state: states[OTHER_PROJECT]?.[0] ?? "",
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			member.client.issues.bulkUpdate({ projectId: PROJECT, ids: [mine.id] }),
			"BAD_REQUEST",
		);
		expect((await item(mine.id)).priority).toBe("none");
		expect((await item(theirs.id)).priority).toBe("none");
	});
});

describe("deleting many work items at once", () => {
	test("deletes them and keeps the sub-items left behind as top-level items", async () => {
		const parent = await newItem("Parent");
		const goneChild = await newItem("Gone child");
		const keptChild = await newItem("Kept child");
		for (const child of [goneChild, keptChild]) {
			await member.client.issue.update({ id: child.id, parentId: parent.id });
		}

		await expectCode(
			guest.client.issues.bulkDelete({
				projectId: PROJECT,
				ids: [parent.id],
			}),
			"FORBIDDEN",
		);

		expect(
			await member.client.issues.bulkDelete({
				projectId: PROJECT,
				ids: [parent.id, goneChild.id],
			}),
		).toEqual({ deleted: 2 });
		await expectCode(item(parent.id), "NOT_FOUND");
		await expectCode(item(goneChild.id), "NOT_FOUND");
		expect((await item(keptChild.id)).parentId).toBeNull();
		const entries = (await activity(keptChild.id)).filter(
			(e) => e.field === "parent",
		);
		expect(entries.at(-1)?.newValue).toBeNull();
	});
});
