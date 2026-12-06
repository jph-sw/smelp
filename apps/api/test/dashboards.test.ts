import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "dashboard_tests";
const PROJECT = "DBGA";
const PRIVATE_PROJECT = "DBGP";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`dbg-${name}-${userCount}@example.test`,
		`dbg-${name}`,
		`dbg-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.44" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let owner: User;
let teammate: User;
let guest: User;
let outsider: User;
const anonymous = createRouterClient(router, {
	context: { headers: new Headers(), ip: "198.51.100.45" },
});

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

const workItems = (query: string, extra: Record<string, unknown> = {}) => ({
	query,
	savedSearchId: null,
	limit: 10,
	columns: ["state", "assignee"],
	...extra,
});

async function createIssue(projectId: string, title: string) {
	const [state] = await owner.client.states.find({ projectId });
	if (!state) throw new Error(`${projectId} has no states`);
	return owner.client.issue.create({
		title,
		description: "",
		state: state.id,
		workspaceId: WORKSPACE,
		projectId,
	});
}

async function runIds(user: User, gadgetId: string) {
	const result = await user.client.dashboards.gadgets.run({ id: gadgetId });
	if (result.type !== "workItems") throw new Error("Expected work items");
	return result.data.items.map((item) => item.id).sort();
}

beforeAll(async () => {
	admin = await createUser("admin");
	owner = await createUser("owner");
	teammate = await createUser("teammate");
	guest = await createUser("guest");
	outsider = await createUser("outsider");

	await admin.client.workspace.create({ name: "Dashboard tests" });
	for (const [id, access] of [
		[PROJECT, "public"],
		[PRIVATE_PROJECT, "private"],
	] as const) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access,
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	await addMember(WORKSPACE, owner.id, "member");
	await addMember(WORKSPACE, teammate.id, "member");
	await addMember(WORKSPACE, guest.id, "guest");
	for (const user of [owner, teammate, guest]) {
		await addMember(PROJECT, user.id, "member");
	}
	await addMember(PRIVATE_PROJECT, owner.id, "member");
});

describe("dashboards", () => {
	test("a new dashboard is personal: only its owner lists, opens and edits it", async () => {
		const dashboard = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "  My board  ",
		});
		expect(dashboard).toMatchObject({
			name: "My board",
			shared: 0,
			userId: owner.id,
			canEdit: true,
		});
		const names = async (user: User) =>
			(await user.client.dashboards.find({ workspaceId: WORKSPACE })).map(
				(found) => found.name,
			);
		expect(await names(owner)).toContain("My board");
		expect(await names(teammate)).not.toContain("My board");
		expect(await names(admin)).not.toContain("My board");
		await expectCode(
			teammate.client.dashboards.get({ id: dashboard.id }),
			"NOT_FOUND",
		);
		await expectCode(
			admin.client.dashboards.delete({ id: dashboard.id }),
			"NOT_FOUND",
		);
		const renamed = await owner.client.dashboards.update({
			id: dashboard.id,
			name: "Renamed",
		});
		expect(renamed.name).toBe("Renamed");
		await owner.client.dashboards.delete({ id: dashboard.id });
		expect(await names(owner)).not.toContain("Renamed");
	});

	test("gadgets keep their order, size and settings, and only the owner changes them", async () => {
		const dashboard = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Layout",
		});
		const first = await owner.client.dashboards.gadgets.add({
			dashboardId: dashboard.id,
			type: "workItems",
			title: "Open",
			config: workItems("is:open"),
		});
		const second = await owner.client.dashboards.gadgets.add({
			dashboardId: dashboard.id,
			type: "workItems",
			title: "Mine",
			config: workItems("assignee:me", { limit: 5 }),
		});
		expect(first).toMatchObject({ position: 0, width: 2, height: 2 });
		expect(second).toMatchObject({ position: 1 });

		const arranged = await owner.client.dashboards.gadgets.arrange({
			dashboardId: dashboard.id,
			gadgets: [
				{ id: second.id, width: 4, height: 1 },
				{ id: first.id, width: 1, height: 3 },
			],
		});
		expect(
			arranged.map(({ id, position, width, height }) => ({
				id,
				position,
				width,
				height,
			})),
		).toEqual([
			{ id: second.id, position: 0, width: 4, height: 1 },
			{ id: first.id, position: 1, width: 1, height: 3 },
		]);

		const updated = await owner.client.dashboards.gadgets.update({
			id: first.id,
			title: "Still open",
			config: workItems(" is:open type:bug ", { columns: ["project"] }),
		});
		expect(updated).toMatchObject({
			title: "Still open",
			type: "workItems",
			config: { query: "is:open type:bug", columns: ["project"] },
		});

		const reopened = await owner.client.dashboards.get({ id: dashboard.id });
		expect(reopened.gadgets.map((gadget) => gadget.title)).toEqual([
			"Mine",
			"Still open",
		]);

		// A list that leaves a gadget out, or names another, is stale.
		await expectCode(
			owner.client.dashboards.gadgets.arrange({
				dashboardId: dashboard.id,
				gadgets: [{ id: first.id, width: 1, height: 1 }],
			}),
			"CONFLICT",
		);
		await expectCode(
			owner.client.dashboards.gadgets.add({
				dashboardId: dashboard.id,
				type: "workItems",
				title: "Empty",
				config: workItems(""),
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			owner.client.dashboards.gadgets.add({
				dashboardId: dashboard.id,
				type: "workItems",
				title: "Too many",
				config: workItems("x", { limit: 500 }),
			}),
			"BAD_REQUEST",
		);

		await owner.client.dashboards.update({ id: dashboard.id, shared: true });
		await expectCode(
			teammate.client.dashboards.gadgets.remove({ id: first.id }),
			"FORBIDDEN",
		);
		await expectCode(
			teammate.client.dashboards.gadgets.arrange({
				dashboardId: dashboard.id,
				gadgets: [],
			}),
			"FORBIDDEN",
		);
		await owner.client.dashboards.gadgets.remove({ id: first.id });
		const afterRemove = await owner.client.dashboards.get({ id: dashboard.id });
		expect(afterRemove.gadgets.map((gadget) => gadget.id)).toEqual([second.id]);
		await owner.client.dashboards.delete({ id: dashboard.id });
	});

	test("a shared dashboard is readable by workspace members, not editable", async () => {
		const dashboard = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Team board",
		});
		await owner.client.dashboards.update({ id: dashboard.id, shared: true });
		for (const user of [teammate, guest, admin]) {
			const seen = await user.client.dashboards.get({ id: dashboard.id });
			expect(seen.canEdit).toBe(false);
		}
		await expectCode(
			teammate.client.dashboards.update({ id: dashboard.id, name: "Ours" }),
			"FORBIDDEN",
		);
		await expectCode(
			outsider.client.dashboards.get({ id: dashboard.id }),
			"NOT_FOUND",
		);
		await expectCode(
			anonymous.dashboards.find({ workspaceId: WORKSPACE }),
			"UNAUTHORIZED",
		);
		await owner.client.dashboards.delete({ id: dashboard.id });
	});

	test("a guest keeps a personal dashboard but can't share it", async () => {
		const dashboard = await guest.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Guest board",
		});
		await expectCode(
			guest.client.dashboards.update({ id: dashboard.id, shared: true }),
			"FORBIDDEN",
		);
		await guest.client.dashboards.delete({ id: dashboard.id });
	});

	test("a gadget runs as the viewer, so it only shows what they can read", async () => {
		const visible = await createIssue(PROJECT, "Dashgadget visible");
		const hidden = await createIssue(PRIVATE_PROJECT, "Dashgadget hidden");
		const dashboard = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Reach",
		});
		const gadget = await owner.client.dashboards.gadgets.add({
			dashboardId: dashboard.id,
			type: "workItems",
			title: "Everything",
			config: workItems("Dashgadget"),
		});
		expect(await runIds(owner, gadget.id)).toEqual(
			[visible.id, hidden.id].sort(),
		);
		await expectCode(
			teammate.client.dashboards.gadgets.run({ id: gadget.id }),
			"NOT_FOUND",
		);
		await owner.client.dashboards.update({ id: dashboard.id, shared: true });
		expect(await runIds(teammate, gadget.id)).toEqual([visible.id]);

		const limited = await owner.client.dashboards.gadgets.add({
			dashboardId: dashboard.id,
			type: "workItems",
			title: "One",
			config: workItems("Dashgadget", { limit: 1 }),
		});
		const result = await owner.client.dashboards.gadgets.run({
			id: limited.id,
		});
		if (result.type !== "workItems") throw new Error("Expected work items");
		expect(result.data).toMatchObject({ total: 2 });
		expect(result.data.items).toHaveLength(1);
		await owner.client.dashboards.delete({ id: dashboard.id });
	});

	test("a gadget can follow a saved search the viewer sees", async () => {
		await createIssue(PROJECT, "Dashsaved item");
		const saved = await owner.client.savedSearches.create({
			workspaceId: WORKSPACE,
			name: "Dashsaved search",
			query: "Dashsaved",
			shared: false,
		});
		const dashboard = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Saved",
		});
		await owner.client.dashboards.update({ id: dashboard.id, shared: true });
		const gadget = await owner.client.dashboards.gadgets.add({
			dashboardId: dashboard.id,
			type: "workItems",
			title: "From saved",
			config: workItems("", { savedSearchId: saved.id }),
		});
		const result = await owner.client.dashboards.gadgets.run({ id: gadget.id });
		if (result.type !== "workItems") throw new Error("Expected work items");
		expect(result.data).toMatchObject({
			query: "Dashsaved",
			savedSearchName: "Dashsaved search",
		});
		expect(result.data.items).toHaveLength(1);
		// The teammate doesn't see the owner's personal saved search.
		await expectCode(
			teammate.client.dashboards.gadgets.run({ id: gadget.id }),
			"BAD_REQUEST",
		);
		await owner.client.savedSearches.update({ id: saved.id, shared: true });
		expect(await runIds(teammate, gadget.id)).toHaveLength(1);
		await owner.client.dashboards.delete({ id: dashboard.id });
		await owner.client.savedSearches.delete({ id: saved.id });
	});

	test("a gadget of a type this version doesn't know still lists, as unsupported", async () => {
		const dashboard = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Future",
		});
		const now = Date.now();
		await sql`INSERT INTO dashboard_gadget ${sql({
			id: crypto.randomUUID(),
			dashboardId: dashboard.id,
			type: "fromTheFuture",
			title: "Future gadget",
			config: "{}",
			position: 0,
			width: 1,
			height: 1,
			createdAt: now,
			updatedAt: now,
		})}`;
		const [gadget] = (await owner.client.dashboards.get({ id: dashboard.id }))
			.gadgets;
		expect(gadget).toMatchObject({
			type: "unsupported",
			config: { type: "fromTheFuture" },
		});
		if (!gadget) throw new Error("Expected the gadget");
		await expectCode(
			owner.client.dashboards.gadgets.run({ id: gadget.id }),
			"BAD_REQUEST",
		);
		await owner.client.dashboards.gadgets.remove({ id: gadget.id });
		await owner.client.dashboards.delete({ id: dashboard.id });
	});
});
