import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";

const sql = new DB().sqlite;

type Member = tables["auth_space_member"];
type Transaction = (
	strings: TemplateStringsArray,
	...values: unknown[]
) => PromiseLike<unknown>;

async function adminsOf(tx: Transaction, spaceId: string) {
	return (await tx`
		SELECT * FROM auth_space_member
		WHERE spaceId = ${spaceId} AND role = 'admin'
		ORDER BY createdAt ASC
	`) as Member[];
}

export const LAST_ADMIN_MESSAGE =
	"Make someone else an admin first, or delete the workspace.";
export const LAST_PROJECT_ADMIN_MESSAGE =
	"Make someone else a project admin first.";

// Every workspace and project needs an admin. Checks inside the transaction so that
// two admins removing each other at the same moment can't leave none. Callers take
// the write lock up front: a transaction that reads first can't wait for another
// process's write, and fails with "database is locked" instead.
async function requireAnotherAdmin(
	tx: Transaction,
	spaceId: string,
	member: Member,
	message: string,
) {
	if (member.role !== "admin") return;
	const others = (await adminsOf(tx, spaceId)).filter(
		(admin) => admin.userId !== member.userId,
	);
	if (others.length === 0) {
		throw new ORPCError("BAD_REQUEST", { message });
	}
}

export async function changeRole(
	spaceId: string,
	member: Member,
	role: Member["role"],
	lastAdminMessage: string,
) {
	await sql.begin("IMMEDIATE", async (tx) => {
		if (role !== "admin") {
			await requireAnotherAdmin(tx, spaceId, member, lastAdminMessage);
		}
		await tx`UPDATE auth_space_member SET role = ${role} WHERE id = ${member.id}`;
	});
}

export async function removeFromProject(
	project: tables["project"],
	member: Member,
) {
	await sql.begin("IMMEDIATE", async (tx) => {
		await requireAnotherAdmin(
			tx,
			project.spaceId,
			member,
			LAST_PROJECT_ADMIN_MESSAGE,
		);
		await tx`DELETE FROM auth_space_member WHERE id = ${member.id}`;

		await tx`
			UPDATE issue SET assignee = NULL
			WHERE projectId = ${project.id} AND assignee = ${member.userId}
		`;
		await tx`
			DELETE FROM issue_watcher
			WHERE userId = ${member.userId}
				AND issueId IN (SELECT id FROM issue WHERE projectId = ${project.id})
		`;
		await tx`
			UPDATE module SET leadId = NULL
			WHERE projectId = ${project.id} AND leadId = ${member.userId}
		`;
		await tx`
			UPDATE project SET
				leadUserId = CASE WHEN leadUserId = ${member.userId} THEN NULL ELSE leadUserId END,
				defaultAssigneeUserId = CASE WHEN defaultAssigneeUserId = ${member.userId}
					THEN NULL ELSE defaultAssigneeUserId END
			WHERE id = ${project.id}
		`;

		const [successor] = await adminsOf(tx, project.spaceId);
		if (successor) {
			await tx`
				UPDATE auth_space SET ownerId = ${successor.userId}
				WHERE id = ${project.spaceId} AND ownerId = ${member.userId}
			`;
		}
	});
}

// Project access is stored separately from workspace access, so leaving a workspace
// has to remove all of it. Otherwise a removed member could still open its projects.
export async function removeFromWorkspace(
	workspace: tables["workspace"],
	member: Member,
) {
	await sql.begin("IMMEDIATE", async (tx) => {
		await requireAnotherAdmin(
			tx,
			workspace.spaceId,
			member,
			LAST_ADMIN_MESSAGE,
		);

		await tx`DELETE FROM auth_space_member WHERE id = ${member.id}`;

		// With the last-admin check above, this always finds someone.
		const [successor] = await adminsOf(tx, workspace.spaceId);
		if (!successor) {
			throw new ORPCError("BAD_REQUEST", { message: LAST_ADMIN_MESSAGE });
		}

		const projects = (await tx`
			SELECT id, spaceId FROM project WHERE workspaceId = ${workspace.id}
		`) as Pick<tables["project"], "id" | "spaceId">[];

		for (const project of projects) {
			const membership = (
				await tx`
					SELECT * FROM auth_space_member
					WHERE spaceId = ${project.spaceId} AND userId = ${member.userId}
				`
			)[0] as Member | undefined;
			if (!membership) continue;

			await tx`DELETE FROM auth_space_member WHERE id = ${membership.id}`;

			// A project left with no admin would have nobody able to manage it.
			if ((await adminsOf(tx, project.spaceId)).length === 0) {
				const replacement: Member = {
					id: crypto.randomUUID(),
					spaceId: project.spaceId,
					userId: successor.userId,
					role: "admin",
					createdAt: Date.now(),
				};
				await tx`
					INSERT INTO auth_space_member ${tx(replacement)}
					ON CONFLICT (spaceId, userId) DO UPDATE SET role = 'admin'
				`;
			}

			await tx`
				UPDATE auth_space SET ownerId = ${successor.userId}
				WHERE id = ${project.spaceId} AND ownerId = ${member.userId}
			`;
		}

		await tx`
			UPDATE issue SET assignee = NULL
			WHERE workspaceId = ${workspace.id} AND assignee = ${member.userId}
		`;
		await tx`
			DELETE FROM issue_watcher
			WHERE userId = ${member.userId}
				AND issueId IN (SELECT id FROM issue WHERE workspaceId = ${workspace.id})
		`;
		await tx`
			UPDATE module SET leadId = NULL
			WHERE leadId = ${member.userId}
				AND projectId IN (SELECT id FROM project WHERE workspaceId = ${workspace.id})
		`;
		await tx`
			UPDATE project SET
				leadUserId = CASE WHEN leadUserId = ${member.userId} THEN NULL ELSE leadUserId END,
				defaultAssigneeUserId = CASE WHEN defaultAssigneeUserId = ${member.userId}
					THEN NULL ELSE defaultAssigneeUserId END
			WHERE workspaceId = ${workspace.id}
				AND ${member.userId} IN (leadUserId, defaultAssigneeUserId)
		`;

		// Links they created shouldn't keep letting people in after they're gone.
		await tx`
			DELETE FROM auth_space_invite
			WHERE spaceId = ${workspace.spaceId}
				AND invitedByUserId = ${member.userId}
				AND acceptedAt IS NULL
		`;

		await tx`
			UPDATE workspace SET ownerId = ${successor.userId}
			WHERE id = ${workspace.id} AND ownerId = ${member.userId}
		`;
		await tx`
			UPDATE auth_space SET ownerId = ${successor.userId}
			WHERE id = ${workspace.spaceId} AND ownerId = ${member.userId}
		`;
	});
}
