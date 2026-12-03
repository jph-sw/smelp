import { roleHasPermission } from "@smelp/auth";
import { DB, type tables, Utils } from "@smelp/db";
import { sendTriageEmail } from "./mail";
import { displayNameOf } from "./names";
import { preferencesOf } from "./notification-preferences";
import { describe, emailEach, readers, track } from "./notifications";
import { pushTo } from "./push";

const sql = new DB().sqlite;
const utils = new Utils();

// The people who can accept or decline a report: members of the project whose
// role lets them change work items, who still belong to its workspace.
async function triagers(project: tables["project"]) {
	const rows = (await sql`
		SELECT projectMember.userId, projectMember.role
		FROM auth_space_member projectMember
		JOIN workspace w ON w.id = ${project.workspaceId}
		JOIN auth_space_member workspaceMember
			ON workspaceMember.spaceId = w.spaceId
			AND workspaceMember.userId = projectMember.userId
		WHERE projectMember.spaceId = ${project.spaceId}
	`) as Pick<tables["auth_space_member"], "userId" | "role">[];
	return rows
		.filter((row) => roleHasPermission(row.role, "content:write"))
		.map((row) => row.userId);
}

/**
 * Tells the project's triagers a report is waiting, through the channels each
 * chose. Each person has one inbox row per project queue, which a newer report
 * refreshes and makes unread again. Push and email go out only when that row
 * wasn't already unread, so a burst of reports is one of each until someone
 * looks. Email skips the digest: the queue is waiting on a person, and the
 * unread row already holds it to one email.
 * Never throws: a report is saved whether or not anyone could be told.
 */
export async function notifyTriagers(
	project: tables["project"],
	report: tables["intake_report"],
) {
	try {
		const actorId = report.reporterId;
		const userIds = (await triagers(project)).filter((id) => id !== actorId);
		if (userIds.length === 0) return;
		const preferences = await preferencesOf(userIds);
		const wanting = (channel: "inbox" | "push" | "email") =>
			userIds.filter((id) => preferences.get(id)?.intake_report[channel]);

		const alreadyUnread = new Set(
			(
				(await sql`
					SELECT userId FROM notification
					WHERE projectId = ${project.id} AND issueId IS NULL AND readAt IS NULL
						AND userId IN ${sql(userIds)}
				`) as Pick<tables["notification"], "userId">[]
			).map((row) => row.userId),
		);

		const inbox = wanting("inbox");
		if (inbox.length > 0) {
			const rows: tables["notification"][] = inbox.map((userId) => ({
				id: crypto.randomUUID(),
				userId,
				workspaceId: project.workspaceId,
				type: "intake_report",
				actorId,
				actorLogin: null,
				issueId: null,
				projectId: project.id,
				commentId: null,
				title: report.title,
				createdAt: report.createdAt,
				readAt: null,
			}));
			await sql`
				INSERT INTO notification ${sql(rows)}
				ON CONFLICT (userId, projectId) WHERE issueId IS NULL DO UPDATE SET
					actorId = excluded.actorId,
					title = excluded.title,
					createdAt = excluded.createdAt,
					readAt = NULL
			`;
		}

		const push = wanting("push").filter((id) => !alreadyUnread.has(id));
		const email = wanting("email").filter((id) => !alreadyUnread.has(id));
		if (push.length === 0 && email.length === 0) return;
		const actor = actorId
			? ((await displayNameOf(actorId)) ?? "Someone")
			: "A visitor";
		const summary = describe("intake_report", actor, report.title);

		if (email.length > 0) {
			const recipients = await readers(email, project.id);
			track(
				emailEach(recipients, (recipient) =>
					sendTriageEmail({
						to: recipient.email,
						workspaceId: project.workspaceId,
						projectId: project.id,
						projectName: project.name,
						summary,
					}),
				),
			);
		}

		if (push.length > 0) {
			track(
				pushTo(
					push.map((userId) => ({
						userId,
						message: {
							title: summary,
							body: project.name,
							url: `/${project.workspaceId}/projects/${project.id}#triage`,
							tag: `triage:${project.id}`,
						},
					})),
				),
			);
		}
	} catch (error) {
		utils.logger.error(
			`Couldn't tell anyone about a report: ${error instanceof Error ? error.message : error}`,
		);
	}
}
