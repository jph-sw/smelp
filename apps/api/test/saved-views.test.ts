import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "view_tests";
const PROJECT = "SVA";
const OTHER_PROJECT = "SVB";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`sv-${name}-${userCount}@example.test`,
		name,
		`sv-${name}-${userCount}`,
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
let teammate: User;
let guest: User;
let outsider: User;
const anonymous = createRouterClient(router, {
	context: { headers: new Headers(), ip: "198.51.100.15" },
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

const viewNames = async (client: User["client"]) =>
	(await client.savedViews.find({ workspaceId: WORKSPACE })).map(
		(view) => view.name,
	);

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	teammate = await createUser("teammate");
	guest = await createUser("guest");
	outsider = await createUser("outsider");

	await admin.client.workspace.create({ name: "View tests" });
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	for (const user of [member, teammate, guest, outsider]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(PROJECT, member.id, "member");
	await addMember(PROJECT, teammate.id, "member");
	await addMember(PROJECT, guest.id, "guest");
	await addMember(OTHER_PROJECT, teammate.id, "member");
});

describe("saved views", () => {
	test("a view keeps custom field filters, groupings, sorts and columns", async () => {
		const search = {
			view: "list",
			sort: "-field:f-tier",
			group: "field:f-owner",
			fields: { "f-tier": ["o-gold", "none"], "f-signed": ["checked"] },
			columns: ["f-tier", "f-owner"],
		};
		const saved = await member.client.savedViews.create({
			projectId: PROJECT,
			name: "Gold customers",
			shared: false,
			search,
		});
		expect(saved.search).toEqual(search);
		await member.client.savedViews.delete({ id: saved.id });
	});

	test("a personal view keeps its search and shows only for its creator", async () => {
		const search = {
			view: "list",
			sort: "priority",
			group: "assignee",
			priority: "urgent",
			assignee: ["unassigned"],
		};
		const saved = await member.client.savedViews.create({
			projectId: PROJECT,
			name: "  Urgent unassigned  ",
			shared: false,
			search,
		});
		expect(saved).toMatchObject({
			name: "Urgent unassigned",
			shared: 0,
			projectId: PROJECT,
			search,
			canEdit: true,
		});

		const [found] = (
			await member.client.savedViews.find({ workspaceId: WORKSPACE })
		).filter((view) => view.id === saved.id);
		expect(found?.search).toEqual(search);
		expect(await viewNames(teammate.client)).not.toContain("Urgent unassigned");
		expect(await viewNames(admin.client)).not.toContain("Urgent unassigned");
		await expectCode(
			teammate.client.savedViews.update({ id: saved.id, name: "Mine now" }),
			"NOT_FOUND",
		);
		await expectCode(
			admin.client.savedViews.delete({ id: saved.id }),
			"NOT_FOUND",
		);
	});

	test("a shared view shows for every project member, and only they and admins change it", async () => {
		const shared = await member.client.savedViews.create({
			projectId: PROJECT,
			name: "Due this week",
			shared: true,
			search: { due: "week" },
		});

		const teammateView = (
			await teammate.client.savedViews.find({ workspaceId: WORKSPACE })
		).find((view) => view.id === shared.id);
		expect(teammateView).toMatchObject({
			name: "Due this week",
			canEdit: false,
		});
		expect(await viewNames(guest.client)).toContain("Due this week");
		expect(await viewNames(outsider.client)).not.toContain("Due this week");

		await expectCode(
			teammate.client.savedViews.update({ id: shared.id, name: "Taken" }),
			"FORBIDDEN",
		);
		await expectCode(
			teammate.client.savedViews.delete({ id: shared.id }),
			"FORBIDDEN",
		);

		const adminView = (
			await admin.client.savedViews.find({ workspaceId: WORKSPACE })
		).find((view) => view.id === shared.id);
		expect(adminView?.canEdit).toBe(true);
		const renamed = await admin.client.savedViews.update({
			id: shared.id,
			name: "Due soon",
			search: { due: "overdue", view: "list" },
		});
		expect(renamed).toMatchObject({
			name: "Due soon",
			search: { due: "overdue", view: "list" },
		});
		expect(await viewNames(teammate.client)).toContain("Due soon");

		await admin.client.savedViews.delete({ id: shared.id });
		expect(await viewNames(member.client)).not.toContain("Due soon");
	});

	test("guests save personal views but can't share them", async () => {
		await expectCode(
			guest.client.savedViews.create({
				projectId: PROJECT,
				name: "Shared by a guest",
				shared: true,
				search: {},
			}),
			"FORBIDDEN",
		);
		const personal = await guest.client.savedViews.create({
			projectId: PROJECT,
			name: "Guest view",
			shared: false,
			search: { q: "login" },
		});
		await expectCode(
			guest.client.savedViews.update({ id: personal.id, shared: true }),
			"FORBIDDEN",
		);
		expect(await viewNames(guest.client)).toContain("Guest view");
	});

	test("only project members save views, and visitors see none", async () => {
		await expectCode(
			outsider.client.savedViews.create({
				projectId: PROJECT,
				name: "Peek",
				shared: false,
				search: {},
			}),
			"NOT_FOUND",
		);
		await expectCode(
			anonymous.savedViews.find({ workspaceId: WORKSPACE }),
			"UNAUTHORIZED",
		);
	});

	test("a view lists under its own project and goes with it", async () => {
		const elsewhere = await teammate.client.savedViews.create({
			projectId: OTHER_PROJECT,
			name: "Other board",
			shared: true,
			search: { type: "bug" },
		});
		expect(await viewNames(member.client)).not.toContain("Other board");
		const listed = (
			await teammate.client.savedViews.find({ workspaceId: WORKSPACE })
		).find((view) => view.id === elsewhere.id);
		expect(listed?.projectId).toBe(OTHER_PROJECT);

		await admin.client.project.delete({ projectId: OTHER_PROJECT });
		const left =
			await sql`SELECT id FROM saved_view WHERE id = ${elsewhere.id}`;
		expect(left).toHaveLength(0);
	});
});
