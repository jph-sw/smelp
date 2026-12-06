import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { isInstancePublic, setInstancePublic } = await import(
	"../src/lib/instance"
);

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

	test("a shared dashboard is readable by workspace members; only its owner and admins edit it", async () => {
		const dashboard = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Team board",
		});
		await owner.client.dashboards.update({ id: dashboard.id, shared: true });
		for (const user of [teammate, guest]) {
			const seen = await user.client.dashboards.get({ id: dashboard.id });
			expect(seen.canEdit).toBe(false);
		}
		expect(
			(await admin.client.dashboards.get({ id: dashboard.id })).canEdit,
		).toBe(true);
		const listed = await admin.client.dashboards.find({
			workspaceId: WORKSPACE,
		});
		expect(listed.find((found) => found.id === dashboard.id)?.canEdit).toBe(
			true,
		);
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
		await expectCode(
			anonymous.dashboards.get({ id: dashboard.id }),
			"UNAUTHORIZED",
		);

		// A workspace admin tidies up a shared dashboard: renames it, changes its
		// gadgets, and can take it private again, which hands it back to the owner.
		const renamed = await admin.client.dashboards.update({
			id: dashboard.id,
			name: "Team board (tidy)",
		});
		expect(renamed).toMatchObject({ name: "Team board (tidy)", canEdit: true });
		const gadget = await admin.client.dashboards.gadgets.add({
			dashboardId: dashboard.id,
			type: "workItems",
			title: "Admin's list",
			config: workItems("is:open"),
		});
		await admin.client.dashboards.gadgets.remove({ id: gadget.id });
		const unshared = await admin.client.dashboards.update({
			id: dashboard.id,
			shared: false,
		});
		expect(unshared).toMatchObject({ shared: 0, canEdit: false });
		await expectCode(
			admin.client.dashboards.get({ id: dashboard.id }),
			"NOT_FOUND",
		);
		await owner.client.dashboards.update({ id: dashboard.id, shared: true });
		await admin.client.dashboards.delete({ id: dashboard.id });
		await expectCode(
			owner.client.dashboards.get({ id: dashboard.id }),
			"NOT_FOUND",
		);
	});

	test("duplicating copies the gadgets into a new private dashboard of the viewer's", async () => {
		const original = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Dupe source",
		});
		const first = await owner.client.dashboards.gadgets.add({
			dashboardId: original.id,
			type: "workItems",
			title: "Dupe first",
			config: workItems("is:open"),
		});
		await owner.client.dashboards.gadgets.add({
			dashboardId: original.id,
			type: "workItems",
			title: "Dupe second",
			config: workItems("type:bug", { limit: 3 }),
		});
		await owner.client.dashboards.gadgets.arrange({
			dashboardId: original.id,
			gadgets: (
				await owner.client.dashboards.get({ id: original.id })
			).gadgets.map((gadget) =>
				gadget.id === first.id
					? { id: gadget.id, width: 4, height: 3 }
					: { id: gadget.id, width: gadget.width, height: gadget.height },
			),
		});
		// A private dashboard is still hidden from the teammate.
		await expectCode(
			teammate.client.dashboards.duplicate({ id: original.id }),
			"NOT_FOUND",
		);
		await owner.client.dashboards.update({ id: original.id, shared: true });

		const copy = await teammate.client.dashboards.duplicate({
			id: original.id,
		});
		expect(copy).toMatchObject({
			name: "Dupe source (copy)",
			userId: teammate.id,
			shared: 0,
			canEdit: true,
		});
		const copied = await teammate.client.dashboards.get({ id: copy.id });
		const source = await owner.client.dashboards.get({ id: original.id });
		const shape = (gadget: (typeof copied.gadgets)[number]) => ({
			type: gadget.type,
			title: gadget.title,
			config: gadget.config,
			position: gadget.position,
			width: gadget.width,
			height: gadget.height,
		});
		expect(copied.gadgets.map(shape)).toEqual(source.gadgets.map(shape));
		expect(
			copied.gadgets.some((gadget) =>
				source.gadgets.some((other) => other.id === gadget.id),
			),
		).toBe(false);

		// The copy is the teammate's own: the owner doesn't see it, and changing it
		// leaves the original alone.
		await expectCode(owner.client.dashboards.get({ id: copy.id }), "NOT_FOUND");
		const [copiedFirst] = copied.gadgets;
		if (!copiedFirst) throw new Error("Expected a copied gadget");
		await teammate.client.dashboards.gadgets.remove({ id: copiedFirst.id });
		expect(
			(await owner.client.dashboards.get({ id: original.id })).gadgets,
		).toHaveLength(2);

		const named = await guest.client.dashboards.duplicate({
			id: original.id,
			name: "Guest's dupe",
		});
		expect(named.name).toBe("Guest's dupe");
		await guest.client.dashboards.delete({ id: named.id });
		await teammate.client.dashboards.delete({ id: copy.id });
		await owner.client.dashboards.delete({ id: original.id });
	});

	test("home opens the member's chosen dashboard, else the workspace default, else the workspace page", async () => {
		const home = (user: User) =>
			user.client.dashboards.home({ workspaceId: WORKSPACE });
		const team = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Home team",
		});
		const mine = await teammate.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Home mine",
		});
		expect(await home(teammate)).toEqual({
			dashboard: null,
			source: null,
			overview: false,
			workspaceDefault: null,
		});

		// Only an admin sets the default, and only to a shared dashboard.
		await expectCode(
			admin.client.dashboards.setWorkspaceHome({
				workspaceId: WORKSPACE,
				dashboardId: team.id,
			}),
			"BAD_REQUEST",
		);
		await owner.client.dashboards.update({ id: team.id, shared: true });
		await expectCode(
			owner.client.dashboards.setWorkspaceHome({
				workspaceId: WORKSPACE,
				dashboardId: team.id,
			}),
			"FORBIDDEN",
		);
		await admin.client.dashboards.setWorkspaceHome({
			workspaceId: WORKSPACE,
			dashboardId: team.id,
		});
		const teamHome = { id: team.id, name: "Home team" };
		expect(await home(teammate)).toEqual({
			dashboard: teamHome,
			source: "workspace",
			overview: false,
			workspaceDefault: teamHome,
		});

		// A personal choice wins over the default.
		await teammate.client.dashboards.setHome({
			workspaceId: WORKSPACE,
			home: { dashboardId: mine.id },
		});
		expect(await home(teammate)).toMatchObject({
			dashboard: { id: mine.id, name: "Home mine" },
			source: "personal",
		});
		expect((await home(guest)).source).toBe("workspace");
		// Nobody picks a dashboard they can't see.
		await expectCode(
			guest.client.dashboards.setHome({
				workspaceId: WORKSPACE,
				home: { dashboardId: mine.id },
			}),
			"NOT_FOUND",
		);

		// The regular page can be chosen over the default, and "default" undoes it.
		await guest.client.dashboards.setHome({
			workspaceId: WORKSPACE,
			home: "overview",
		});
		expect(await home(guest)).toEqual({
			dashboard: null,
			source: null,
			overview: true,
			workspaceDefault: teamHome,
		});
		await guest.client.dashboards.setHome({
			workspaceId: WORKSPACE,
			home: "default",
		});
		expect((await home(guest)).source).toBe("workspace");

		// Deleting the chosen dashboard falls back to the default.
		await teammate.client.dashboards.delete({ id: mine.id });
		expect((await home(teammate)).source).toBe("workspace");

		// A teammate's choice of a shared dashboard falls back once it goes
		// private, and taking the default private clears it for good.
		await teammate.client.dashboards.setHome({
			workspaceId: WORKSPACE,
			home: { dashboardId: team.id },
		});
		expect((await home(teammate)).source).toBe("personal");
		await owner.client.dashboards.update({ id: team.id, shared: false });
		expect(await home(teammate)).toEqual({
			dashboard: null,
			source: null,
			overview: false,
			workspaceDefault: null,
		});
		await owner.client.dashboards.update({ id: team.id, shared: true });
		expect(await home(teammate)).toMatchObject({
			source: "personal",
			workspaceDefault: null,
		});
		expect(
			(await admin.client.workspace.find({ workspaceId: WORKSPACE }))
				.homeDashboardId,
		).toBeNull();

		await expectCode(home(outsider), "NOT_FOUND");
		await owner.client.dashboards.delete({ id: team.id });
		expect((await home(teammate)).source).toBeNull();
	});

	test("on a public workspace a visitor opens a shared dashboard and sees only public projects' items", async () => {
		const wasPublic = await isInstancePublic();
		const open = await createIssue(PROJECT, "Dashpublic open");
		const secret = await createIssue(PRIVATE_PROJECT, "Dashpublic secret");
		const shared = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Dashpublic shared",
		});
		const personal = await owner.client.dashboards.create({
			workspaceId: WORKSPACE,
			name: "Dashpublic personal",
		});
		await owner.client.dashboards.update({ id: shared.id, shared: true });
		const gadget = await owner.client.dashboards.gadgets.add({
			dashboardId: shared.id,
			type: "workItems",
			title: "Dashpublic",
			config: workItems("Dashpublic"),
		});
		const mine = await owner.client.dashboards.gadgets.add({
			dashboardId: shared.id,
			type: "workItems",
			title: "Mine",
			config: workItems("Dashpublic assignee:me"),
		});
		await owner.client.issue.update({ id: open.id, assignee: owner.id });
		const visitorIds = async (client: typeof anonymous, id: string) => {
			const result = await client.dashboards.gadgets.run({ id });
			if (result.type !== "workItems") throw new Error("Expected work items");
			return result.data.items.map((item) => item.id);
		};

		try {
			// Closed until the workspace and the instance are both public.
			await admin.client.workspace.update({
				workspaceId: WORKSPACE,
				public: true,
			});
			await setInstancePublic(false);
			await expectCode(
				anonymous.dashboards.get({ id: shared.id }),
				"UNAUTHORIZED",
			);
			await setInstancePublic(true);

			const seen = await anonymous.dashboards.get({ id: shared.id });
			expect(seen).toMatchObject({ name: "Dashpublic shared", canEdit: false });
			const listed = (
				await anonymous.dashboards.find({ workspaceId: WORKSPACE })
			).map((found) => found.id);
			expect(listed).toContain(shared.id);
			expect(listed).not.toContain(personal.id);
			await expectCode(
				anonymous.dashboards.get({ id: personal.id }),
				"UNAUTHORIZED",
			);

			// The owner sees both items; a visitor, or a signed-in outsider, only
			// the public project's, and "me" is nobody.
			expect(await visitorIds(owner.client, gadget.id)).toHaveLength(2);
			for (const client of [anonymous, outsider.client]) {
				expect(await visitorIds(client, gadget.id)).toEqual([open.id]);
				expect(await visitorIds(client, mine.id)).toEqual([]);
			}
			expect(await visitorIds(owner.client, mine.id)).toEqual([open.id]);
			expect(secret.id).not.toBe(open.id);

			// Reading isn't keeping: no edits, copies or home for outside readers.
			await expectCode(
				anonymous.dashboards.update({ id: shared.id, name: "Mine now" }),
				"UNAUTHORIZED",
			);
			await expectCode(
				outsider.client.dashboards.update({ id: shared.id, name: "Mine now" }),
				"FORBIDDEN",
			);
			await expectCode(
				outsider.client.dashboards.duplicate({ id: shared.id }),
				"FORBIDDEN",
			);
			await expectCode(
				anonymous.dashboards.duplicate({ id: shared.id }),
				"UNAUTHORIZED",
			);
			expect(
				await anonymous.dashboards.home({ workspaceId: WORKSPACE }),
			).toMatchObject({ dashboard: null });
			await expectCode(
				anonymous.dashboards.setHome({
					workspaceId: WORKSPACE,
					home: { dashboardId: shared.id },
				}),
				"UNAUTHORIZED",
			);

			// A visitor who used to see a public project loses it once it's private.
			await admin.client.project.update({
				projectId: PROJECT,
				access: "private",
			});
			expect(await visitorIds(anonymous, gadget.id)).toEqual([]);
		} finally {
			await admin.client.project.update({
				projectId: PROJECT,
				access: "public",
			});
			await admin.client.workspace.update({
				workspaceId: WORKSPACE,
				public: false,
			});
			await setInstancePublic(wasPublic);
			await owner.client.dashboards.delete({ id: shared.id });
			await owner.client.dashboards.delete({ id: personal.id });
		}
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
		if (result.type !== "workItems") throw new Error(result.type);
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
		if (result.type !== "workItems") throw new Error(result.type);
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
