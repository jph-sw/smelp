import { beforeEach, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let counter = 0;
async function createUser(name: string) {
	counter += 1;
	const { session, user } = await auth.signUp(
		`team-${name}-${counter}@example.test`,
		name,
		`team-${name}-${counter}`,
		"correct-horse-battery",
	);
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: {
				headers: new Headers({
					cookie: `auth_session=${session.authSessionToken}`,
				}),
				ip: "198.18.1.1",
			},
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

async function addMember(spaceId: string, userId: string, role: string) {
	const id = crypto.randomUUID();
	const member = { id, spaceId, userId, role, createdAt: Date.now() + counter };
	counter += 1;
	await sql`INSERT INTO auth_space_member ${sql(member)}`;
	return id;
}

const memberRow = async (spaceId: string, userId: string) =>
	(
		await sql`SELECT * FROM auth_space_member WHERE spaceId = ${spaceId} AND userId = ${userId}`
	)[0] as { id: string; role: string } | undefined;

let owner: User;
let admin2: User;
let member: User;
let guest: User;
let outsider: User;
let workspaceId: string;
let projectId: string;

// A fresh workspace per test, since these tests change who belongs to it.
beforeEach(async () => {
	owner = await createUser("owner");
	admin2 = await createUser("admin2");
	member = await createUser("member");
	guest = await createUser("guest");
	outsider = await createUser("outsider");

	counter += 1;
	const workspace = await owner.client.workspace.create({
		name: `Team ${counter}`,
	});
	workspaceId = workspace.id;
	await addMember(workspaceId, admin2.id, "admin");
	await addMember(workspaceId, member.id, "member");
	await addMember(workspaceId, guest.id, "guest");

	counter += 1;
	projectId = `T${counter % 9999}`;
	await owner.client.project.create({
		id: projectId,
		name: `Project ${projectId}`,
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId,
	});
});

const idOf = async (userId: string) => {
	const row = await memberRow(workspaceId, userId);
	if (!row) throw new Error("Expected a membership");
	return row.id;
};

describe("removing a workspace member", () => {
	test("only workspace admins can do it", async () => {
		const memberId = await idOf(guest.id);
		for (const user of [member, guest, outsider]) {
			await expectCode(
				user.client.workspaceMembers.remove({ workspaceId, memberId }),
				user === outsider ? "NOT_FOUND" : "FORBIDDEN",
			);
		}
	});

	test("removes project access too, not just the workspace", async () => {
		await addMember(projectId, member.id, "member");
		expect(
			(await member.client.issues.find({ projectId })).items.length,
		).toBeGreaterThanOrEqual(0);

		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(member.id),
		});

		await expectCode(member.client.issues.find({ projectId }), "NOT_FOUND");
		await expectCode(member.client.projects.find({ workspaceId }), "NOT_FOUND");
		expect(await memberRow(projectId, member.id)).toBeUndefined();
		expect(await member.client.workspaces.find()).toEqual([]);
	});

	test("unassigns their work items and keeps the items", async () => {
		await addMember(projectId, member.id, "member");
		const states = await owner.client.states.find({ projectId });
		const state = states[0]?.id ?? "";
		const issue = await owner.client.issue.create({
			title: "Theirs",
			description: "",
			state,
			assignee: member.id,
			workspaceId,
			projectId,
		});

		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(member.id),
		});

		const after = await owner.client.issue.find({ issueId: issue.id });
		expect(after.assignee).toBeNull();
		expect(after.title).toBe("Theirs");
	});

	test("clears their module leads across the workspace and keeps modules in other workspaces", async () => {
		await addMember(projectId, member.id, "member");
		const memberModule = await owner.client.modules.create({
			projectId,
			name: "Core",
			leadId: member.id,
		});
		const ownerModule = await owner.client.modules.create({
			projectId,
			name: "Other",
			leadId: owner.id,
		});

		const otherWorkspace = await owner.client.workspace.create({
			name: `Elsewhere ${counter}`,
		});
		await addMember(otherWorkspace.id, member.id, "member");
		counter += 1;
		const otherProjectId = `W${counter % 9999}`;
		await owner.client.project.create({
			id: otherProjectId,
			name: `Project ${otherProjectId}`,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: otherWorkspace.id,
		});
		await addMember(otherProjectId, member.id, "member");
		const elsewhereModule = await owner.client.modules.create({
			projectId: otherProjectId,
			name: "Elsewhere",
			leadId: member.id,
		});

		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(member.id),
		});

		const leadOf = async (id: string) =>
			(
				(await sql`SELECT leadId FROM module WHERE id = ${id}`)[0] as {
					leadId: string | null;
				}
			).leadId;

		expect(await leadOf(memberModule?.id ?? "")).toBeNull();
		expect(await leadOf(ownerModule?.id ?? "")).toBe(owner.id);
		expect(await leadOf(elsewhereModule?.id ?? "")).toBe(member.id);
	});

	test("cancels invite links they created", async () => {
		const { token } = await admin2.client.workspaceInvites.create({
			workspaceId,
			role: "admin",
		});

		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(admin2.id),
		});

		await expectCode(
			owner.client.workspaceInvites.preview({ token }),
			"NOT_FOUND",
		);
	});

	test("hands over a project that would have no admin", async () => {
		// The project's only admin is removed, while the remover isn't in the project.
		await sql`DELETE FROM auth_space_member WHERE spaceId = ${projectId}`;
		await addMember(projectId, admin2.id, "admin");

		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(admin2.id),
		});

		expect((await memberRow(projectId, owner.id))?.role).toBe("admin");
		await owner.client.project.update({ projectId, name: "Still managed" });
	});

	test("promotes an existing project member rather than duplicating them", async () => {
		await sql`DELETE FROM auth_space_member WHERE spaceId = ${projectId}`;
		await addMember(projectId, admin2.id, "admin");
		await addMember(projectId, owner.id, "guest");

		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(admin2.id),
		});

		const rows = await sql`
			SELECT role FROM auth_space_member WHERE spaceId = ${projectId} AND userId = ${owner.id}
		`;
		expect(rows.length).toBe(1);
		expect((rows[0] as { role: string }).role).toBe("admin");
	});

	test("can't remove the last admin", async () => {
		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(admin2.id),
		});
		await expectCode(
			owner.client.workspaceMembers.remove({
				workspaceId,
				memberId: await idOf(owner.id),
			}),
			"BAD_REQUEST",
		);
		expect((await memberRow(workspaceId, owner.id))?.role).toBe("admin");
	});

	test("two admins removing each other can't leave none", async () => {
		const [ownerId, admin2Id] = [await idOf(owner.id), await idOf(admin2.id)];
		await Promise.allSettled([
			owner.client.workspaceMembers.remove({ workspaceId, memberId: admin2Id }),
			admin2.client.workspaceMembers.remove({ workspaceId, memberId: ownerId }),
		]);
		const admins = await sql`
			SELECT id FROM auth_space_member WHERE spaceId = ${workspaceId} AND role = 'admin'
		`;
		expect(admins.length).toBeGreaterThanOrEqual(1);
	});

	test("a member id from another workspace is rejected", async () => {
		const other = await createUser("other");
		const theirs = await other.client.workspace.create({
			name: `Elsewhere ${counter}`,
		});
		const row = await memberRow(theirs.id, other.id);
		await expectCode(
			owner.client.workspaceMembers.remove({
				workspaceId,
				memberId: row?.id ?? "",
			}),
			"NOT_FOUND",
		);
		expect(await memberRow(theirs.id, other.id)).toBeDefined();
	});
});

describe("changing a role", () => {
	test("only workspace admins can do it", async () => {
		const memberId = await idOf(member.id);
		for (const user of [member, guest, outsider]) {
			await expectCode(
				user.client.workspaceMembers.updateRole({
					workspaceId,
					memberId,
					role: "admin",
				}),
				user === outsider ? "NOT_FOUND" : "FORBIDDEN",
			);
		}
	});

	test("the new role takes effect straight away", async () => {
		await expectCode(
			member.client.workspaceInvites.find({ workspaceId }),
			"FORBIDDEN",
		);
		await owner.client.workspaceMembers.updateRole({
			workspaceId,
			memberId: await idOf(member.id),
			role: "admin",
		});
		await member.client.workspaceInvites.find({ workspaceId });

		await owner.client.workspaceMembers.updateRole({
			workspaceId,
			memberId: await idOf(member.id),
			role: "guest",
		});
		await expectCode(
			member.client.project.create({
				id: "NOPE",
				name: "Not allowed",
				description: "",
				access: "public",
				icon: "AppWindowIcon",
				workspaceId,
			}),
			"FORBIDDEN",
		);
	});

	test("can't demote the last admin, including yourself", async () => {
		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(admin2.id),
		});
		await expectCode(
			owner.client.workspaceMembers.updateRole({
				workspaceId,
				memberId: await idOf(owner.id),
				role: "member",
			}),
			"BAD_REQUEST",
		);
	});

	test("an admin can step down when another admin remains", async () => {
		await owner.client.workspaceMembers.updateRole({
			workspaceId,
			memberId: await idOf(owner.id),
			role: "member",
		});
		expect((await memberRow(workspaceId, owner.id))?.role).toBe("member");
	});
});

describe("leaving a workspace", () => {
	test("anyone can leave, and it removes their access", async () => {
		await addMember(projectId, guest.id, "guest");
		await guest.client.workspaceMembers.leave({ workspaceId });

		expect(await memberRow(workspaceId, guest.id)).toBeUndefined();
		expect(await memberRow(projectId, guest.id)).toBeUndefined();
		await expectCode(guest.client.issues.find({ projectId }), "NOT_FOUND");
	});

	test("the last admin can't leave", async () => {
		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(admin2.id),
		});
		await expectCode(
			owner.client.workspaceMembers.leave({ workspaceId }),
			"BAD_REQUEST",
		);
	});

	test("ownership passes to a remaining admin", async () => {
		await owner.client.workspaceMembers.leave({ workspaceId });

		const workspace = (
			await sql`SELECT ownerId FROM workspace WHERE id = ${workspaceId}`
		)[0] as { ownerId: string };
		const space = (
			await sql`SELECT ownerId FROM auth_space WHERE id = ${projectId}`
		)[0] as { ownerId: string };
		expect(workspace.ownerId).toBe(admin2.id);
		expect(space.ownerId).toBe(admin2.id);
		await admin2.client.project.update({ projectId, name: "Handed over" });
	});

	test("someone who isn't a member can't leave", () =>
		expectCode(
			outsider.client.workspaceMembers.leave({ workspaceId }),
			"NOT_FOUND",
		));
});

describe("project members", () => {
	test("the last project admin can't be removed", async () => {
		const row = await memberRow(projectId, owner.id);
		await expectCode(
			owner.client.projectMembers.remove({
				projectId,
				memberId: row?.id ?? "",
			}),
			"BAD_REQUEST",
		);

		await addMember(projectId, admin2.id, "admin");
		await owner.client.projectMembers.remove({
			projectId,
			memberId: row?.id ?? "",
		});
		expect(await memberRow(projectId, owner.id)).toBeUndefined();
	});

	test("removing someone clears their assignments, watching, module leads and ownership in that project only", async () => {
		const otherProjectId = `U${counter % 9999}`;
		await owner.client.project.create({
			id: otherProjectId,
			name: `Project ${otherProjectId}`,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId,
		});

		const setUp = async (inProject: string) => {
			await addMember(inProject, member.id, "admin");
			const state =
				(await owner.client.states.find({ projectId: inProject }))[0]?.id ?? "";
			const issue = await owner.client.issue.create({
				title: "Theirs",
				description: "",
				state,
				assignee: member.id,
				workspaceId,
				projectId: inProject,
			});
			await sql`
				INSERT OR IGNORE INTO issue_watcher (issueId, userId, createdAt)
				VALUES (${issue.id}, ${member.id}, ${Date.now()})
			`;
			const module = await owner.client.modules.create({
				projectId: inProject,
				name: "Billing",
				leadId: member.id,
			});
			await sql`UPDATE auth_space SET ownerId = ${member.id} WHERE id = ${inProject}`;
			return { issueId: issue.id, moduleId: module?.id ?? "" };
		};
		const removed = await setUp(projectId);
		const kept = await setUp(otherProjectId);

		const row = await memberRow(projectId, member.id);
		await owner.client.projectMembers.remove({
			projectId,
			memberId: row?.id ?? "",
		});

		const references = async (
			inProject: string,
			{ issueId, moduleId }: { issueId: string; moduleId: string },
		) => ({
			assignee: (
				(await sql`SELECT assignee FROM issue WHERE id = ${issueId}`)[0] as {
					assignee: string | null;
				}
			).assignee,
			watching:
				(
					await sql`SELECT 1 FROM issue_watcher WHERE issueId = ${issueId} AND userId = ${member.id}`
				).length > 0,
			lead: (
				(await sql`SELECT leadId FROM module WHERE id = ${moduleId}`)[0] as {
					leadId: string | null;
				}
			).leadId,
			owner: (
				(
					await sql`SELECT ownerId FROM auth_space WHERE id = ${inProject}`
				)[0] as {
					ownerId: string;
				}
			).ownerId,
		});

		expect(await references(projectId, removed)).toEqual({
			assignee: null,
			watching: false,
			lead: null,
			owner: owner.id,
		});
		expect(await references(otherProjectId, kept)).toEqual({
			assignee: member.id,
			watching: true,
			lead: member.id,
			owner: member.id,
		});
	});
});

describe("changing a project role", () => {
	const projectRole = async (userId: string) =>
		(await owner.client.projectMembers.find({ projectId })).find(
			(m) => m.userId === userId,
		)?.role;

	test("a project admin changes a role, and it sticks", async () => {
		const memberId = await addMember(projectId, member.id, "member");
		await owner.client.projectMembers.updateRole({
			projectId,
			memberId,
			role: "admin",
		});
		expect(await projectRole(member.id)).toBe("admin");
	});

	test("only project admins can do it", async () => {
		const memberId = await addMember(projectId, member.id, "member");
		await addMember(projectId, guest.id, "guest");
		for (const user of [member, guest, outsider]) {
			await expectCode(
				user.client.projectMembers.updateRole({
					projectId,
					memberId,
					role: "admin",
				}),
				user === outsider ? "NOT_FOUND" : "FORBIDDEN",
			);
		}
		expect(await projectRole(member.id)).toBe("member");
	});

	test("can't demote the only project admin", async () => {
		const row = await memberRow(projectId, owner.id);
		await expect(
			owner.client.projectMembers.updateRole({
				projectId,
				memberId: row?.id ?? "",
				role: "member",
			}),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: "Make someone else a project admin first.",
		});
		expect(await projectRole(owner.id)).toBe("admin");
	});

	test("an admin can step down when another project admin remains", async () => {
		await addMember(projectId, admin2.id, "admin");
		const row = await memberRow(projectId, owner.id);
		await owner.client.projectMembers.updateRole({
			projectId,
			memberId: row?.id ?? "",
			role: "member",
		});
		expect(await projectRole(owner.id)).toBe("member");
	});

	test("a member of another space isn't found", async () => {
		await expectCode(
			owner.client.projectMembers.updateRole({
				projectId,
				memberId: await idOf(member.id),
				role: "admin",
			}),
			"NOT_FOUND",
		);
	});
});

describe("opening the board on the current cycle", () => {
	test("is off for a new project and a project admin can turn it on and off", async () => {
		const read = async () =>
			(await owner.client.project.find({ projectId })).boardOpensOnCurrentCycle;
		expect(await read()).toBe(0);

		await owner.client.project.update({
			projectId,
			boardOpensOnCurrentCycle: true,
		});
		expect(await read()).toBe(1);

		await owner.client.project.update({
			projectId,
			boardOpensOnCurrentCycle: false,
		});
		expect(await read()).toBe(0);
	});

	test("a project member can't change it", async () => {
		await addMember(projectId, member.id, "member");
		await expectCode(
			member.client.project.update({
				projectId,
				boardOpensOnCurrentCycle: true,
			}),
			"FORBIDDEN",
		);
	});
});

describe("project lead and default assignee", () => {
	const people = async () => {
		const project = await owner.client.project.find({ projectId });
		return {
			lead: project.leadUserId,
			defaultAssignee: project.defaultAssigneeUserId,
		};
	};
	const create = async (assignee?: string | null) => {
		const state = (await owner.client.states.find({ projectId }))[0]?.id ?? "";
		const issue = await owner.client.issue.create({
			title: "New",
			description: "",
			state,
			workspaceId,
			projectId,
			...(assignee === undefined ? {} : { assignee }),
		});
		return (await owner.client.issue.find({ issueId: issue.id })).assignee;
	};

	test("a project admin sets and clears them, and the projects list names the lead", async () => {
		await addMember(projectId, member.id, "member");
		expect(await people()).toEqual({ lead: null, defaultAssignee: null });

		await owner.client.project.update({
			projectId,
			leadUserId: owner.id,
			defaultAssigneeUserId: member.id,
		});
		expect(await people()).toEqual({
			lead: owner.id,
			defaultAssignee: member.id,
		});
		const listed = (await owner.client.projects.find({ workspaceId })).find(
			(project) => project.id === projectId,
		);
		expect(listed?.leadName).toStartWith("team-owner-");

		await owner.client.project.update({ projectId, name: "Renamed" });
		expect(await people()).toEqual({
			lead: owner.id,
			defaultAssignee: member.id,
		});

		await owner.client.project.update({
			projectId,
			leadUserId: null,
			defaultAssigneeUserId: null,
		});
		expect(await people()).toEqual({ lead: null, defaultAssignee: null });
	});

	test("only project members can be chosen, and only by a project admin", async () => {
		await addMember(projectId, member.id, "member");
		for (const field of ["leadUserId", "defaultAssigneeUserId"] as const) {
			await expectCode(
				owner.client.project.update({ projectId, [field]: admin2.id }),
				"BAD_REQUEST",
			);
			await expectCode(
				member.client.project.update({ projectId, [field]: member.id }),
				"FORBIDDEN",
			);
		}
		expect(await people()).toEqual({ lead: null, defaultAssignee: null });
	});

	test("a new item with no assignee goes to the default assignee", async () => {
		await addMember(projectId, member.id, "member");
		expect(await create()).toBeNull();

		await owner.client.project.update({
			projectId,
			defaultAssigneeUserId: member.id,
		});
		expect(await create()).toBe(member.id);
		expect(await create(owner.id)).toBe(owner.id);
		expect(await create(null)).toBeNull();
		expect(await create("")).toBeNull();
	});

	test("leaving the project clears both, and the next item is unassigned", async () => {
		const memberId = await addMember(projectId, member.id, "member");
		await owner.client.project.update({
			projectId,
			leadUserId: member.id,
			defaultAssigneeUserId: member.id,
		});

		await owner.client.projectMembers.remove({ projectId, memberId });

		expect(await people()).toEqual({ lead: null, defaultAssignee: null });
		expect(await create()).toBeNull();
	});

	test("leaving the workspace clears both, and another person's stay", async () => {
		await addMember(projectId, member.id, "member");
		await addMember(projectId, admin2.id, "member");
		await owner.client.project.update({
			projectId,
			leadUserId: admin2.id,
			defaultAssigneeUserId: member.id,
		});

		await owner.client.workspaceMembers.remove({
			workspaceId,
			memberId: await idOf(member.id),
		});

		expect(await people()).toEqual({ lead: admin2.id, defaultAssignee: null });
	});
});

describe("listing project members", () => {
	// Names that sort differently by case, by insert order and by random id.
	const names = ["zoe", "Mia", "bea", "Carl", "adam", "Yuri"];
	const byName = (list: { fullName: string }[]) => list.map((m) => m.fullName);
	const sorted = (list: string[]) =>
		[...list].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

	test("comes back ordered by full name, ignoring case", async () => {
		for (const name of names) {
			const user = await createUser(name);
			await addMember(workspaceId, user.id, "member");
			await addMember(projectId, user.id, "member");
		}

		const members = await owner.client.projectMembers.find({ projectId });
		expect(byName(members)).toEqual(sorted([...names, "owner"]));
		expect(
			byName(await owner.client.projectMembers.find({ projectId })),
		).toEqual(byName(members));
	});

	test("people who could join come back ordered by full name too", async () => {
		for (const name of names) {
			const user = await createUser(name);
			await addMember(workspaceId, user.id, "member");
		}

		const available = await owner.client.projectMembers.findAvailable({
			projectId,
		});
		expect(byName(available)).toEqual(
			sorted([...names, "admin2", "member", "guest"]),
		);
	});
});

describe("listing workspace members", () => {
	test("comes back ordered by full name, ignoring case", async () => {
		const names = ["zoe", "Mia", "bea", "Carl", "adam", "Yuri"];
		for (const name of names) {
			const user = await createUser(name);
			await addMember(workspaceId, user.id, "member");
		}

		const byName = (list: { fullName: string }[]) =>
			list.map((m) => m.fullName);
		const expected = [...names, "owner", "admin2", "member", "guest"].sort(
			(a, b) => a.toLowerCase().localeCompare(b.toLowerCase()),
		);

		const members = await owner.client.workspaceMembers.find({ workspaceId });
		expect(byName(members)).toEqual(expected);
		expect(
			byName(await owner.client.workspaceMembers.find({ workspaceId })),
		).toEqual(expected);
	});
});
