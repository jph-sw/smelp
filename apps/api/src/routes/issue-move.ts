import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import {
	customFieldValuesOf,
	emitCustomFieldChanges,
	remapCustomFieldValues,
} from "../lib/custom-field-values";
import { freezeCompleted } from "../lib/cycle-snapshot";
import {
	emitReleaseChanges,
	releaseIdsOfIssue,
	remapIssueReleases,
} from "../lib/issue-releases";
import { findIssueType, matchingIssueType } from "../lib/issue-type";
import { labelIdsOfIssue } from "../lib/labels";
import { displayNameOf } from "../lib/names";
import { rankAtEnd } from "../lib/rank";
import { sameResolutionIn } from "../lib/resolution";
import { requireMayMoveInto } from "../lib/workflow-move-permission";
import { base } from "../orpc";

const sql = new DB().sqlite;

// The item takes a new key from the target project's counter and keeps its
// comments, activity, links, attachments, relations and watchers. What belongs
// to the old project can't come along: its cycle, module and parent are cleared,
// labels carry over only where the target has one with the same name, custom
// field values only where it has a field with the same name and type, releases
// only where it has one with the same name, and its
// sub-items stay behind as top-level items. Watchers and the assignee who aren't
// members of the target project are dropped, since they couldn't open it there.
export const moveIssue = base
	.input(
		v.object({
			id: v.string(),
			projectId: v.pipe(v.string(), v.minLength(1)),
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);

		const found = (
			await sql`SELECT * FROM issue WHERE id = ${input.id} AND deletedAt IS NULL`
		)[0] as tables["issue"] | undefined;
		if (!found) throw new ORPCError("NOT_FOUND");
		if (found.projectId === input.projectId) {
			throw new ORPCError("BAD_REQUEST", {
				message: "The work item is already in this project",
			});
		}

		await requireProjectPermission(
			context.headers,
			found.projectId,
			"content:write",
		);
		const { project: target, access } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"content:write",
		);
		if (target.workspaceId !== found.workspaceId) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Work items can only move to a project in the same workspace",
			});
		}

		const now = Date.now();
		const moved = await sql.begin("IMMEDIATE", async (tx) => {
			// Read again under the write lock, so the move works from what's there now.
			const [old] = (await tx`
				SELECT * FROM issue WHERE id = ${input.id} AND deletedAt IS NULL
			`) as tables["issue"][];
			if (!old) throw new ORPCError("NOT_FOUND");
			if (old.projectId !== found.projectId) {
				throw new ORPCError("CONFLICT", {
					message: "The work item moved while you were moving it",
				});
			}

			// The state in the target with the same meaning, else its default. Its
			// required fields don't stop the move: the item can't take the target's
			// cycle, module or labels before it gets there, so they apply to its
			// next move instead.
			const [state] = (await tx`
				SELECT s.id FROM state s
				WHERE s.projectId = ${target.id}
				ORDER BY
					s."group" = (SELECT "group" FROM state WHERE id = ${old.state}) DESC,
					s.isDefault DESC,
					s.position ASC
				LIMIT 1
			`) as Pick<tables["state"], "id">[];
			if (!state) throw new Error(`Project ${target.id} has no states`);

			const [member] = old.assignee
				? ((await tx`
						SELECT userId FROM auth_space_member
						WHERE spaceId = ${target.spaceId} AND userId = ${old.assignee}
					`) as { userId: string }[])
				: [];
			const assignee = member ? old.assignee : null;
			// Landing in a state counts as moving into it, so the target's rule
			// on who may do that applies.
			await requireMayMoveInto(tx, {
				access,
				userId: caller.userId,
				stateId: state.id,
				assignees: [assignee],
			});

			await freezeCompleted(tx, [old.cycleId]);

			const [counter] = (await tx`
				UPDATE project_counter SET lastNumber = lastNumber + 1
				WHERE projectId = ${target.id}
				RETURNING lastNumber
			`) as Pick<tables["project_counter"], "lastNumber">[];
			if (!counter) throw new Error(`Project ${target.id} has no counter`);
			const newId = `${target.id}-${counter.lastNumber}`;

			// The type of the same name there, else one of the same kind.
			const oldType = await findIssueType(old.projectId, old.type, tx);
			const type = await matchingIssueType(
				oldType ?? { name: old.type, kind: "standard" },
				target.id,
				tx,
			);

			const row: tables["issue"] = {
				...old,
				id: newId,
				projectId: target.id,
				type: type.name,
				state: state.id,
				assignee,
				parentId: null,
				cycleId: null,
				moduleId: null,
				rank: await rankAtEnd(tx, target.id),
				// The target's resolution of the same name, else its default.
				resolutionId: await sameResolutionIn(tx, old.resolutionId, target.id),
				updatedAt: now,
				updatedBy: caller.userId,
			};
			await tx`INSERT INTO issue ${tx(row)}`;

			const children = (await tx`
				SELECT id, title FROM issue
				WHERE parentId = ${old.id} AND deletedAt IS NULL
			`) as Pick<tables["issue"], "id" | "title">[];
			await tx`
				UPDATE issue SET parentId = NULL, updatedAt = ${now}, updatedBy = ${caller.userId}
				WHERE parentId = ${old.id}
			`;

			// Moving the comments rewrites both items' search rows through their triggers.
			await tx`UPDATE comment SET issueId = ${newId} WHERE issueId = ${old.id}`;
			await tx`UPDATE issue_link SET issueId = ${newId} WHERE issueId = ${old.id}`;
			await tx`UPDATE attachment SET issueId = ${newId} WHERE issueId = ${old.id}`;
			await tx`UPDATE issue_github_ref SET issueId = ${newId} WHERE issueId = ${old.id}`;
			await tx`UPDATE intake_report SET issueId = ${newId} WHERE issueId = ${old.id}`;
			await tx`UPDATE issue_relation SET sourceId = ${newId} WHERE sourceId = ${old.id}`;
			await tx`UPDATE issue_relation SET targetId = ${newId} WHERE targetId = ${old.id}`;
			await tx`
				UPDATE issue_watcher SET issueId = ${newId}
				WHERE issueId = ${old.id}
					AND userId IN (SELECT userId FROM auth_space_member WHERE spaceId = ${target.spaceId})
			`;
			await tx`
				UPDATE notification SET issueId = ${newId}, projectId = ${target.id}
				WHERE issueId = ${old.id}
					AND userId IN (SELECT userId FROM auth_space_member WHERE spaceId = ${target.spaceId})
			`;
			// So the assignee isn't reminded again about the same due date, and
			// pending digest lines still go out.
			await tx`UPDATE due_reminder SET issueId = ${newId} WHERE issueId = ${old.id}`;
			await tx`
				UPDATE email_digest_entry SET issueId = ${newId}, projectId = ${target.id}
				WHERE issueId = ${old.id}
					AND userId IN (SELECT userId FROM auth_space_member WHERE spaceId = ${target.spaceId})
			`;
			await tx`
				INSERT INTO issue_label (issueId, labelId)
				SELECT ${newId}, theirs.id
				FROM issue_label
				JOIN label ours ON ours.id = issue_label.labelId
				JOIN label theirs
					ON theirs.projectId = ${target.id}
					AND theirs.name = ours.name COLLATE NOCASE
				WHERE issue_label.issueId = ${old.id}
			`;

			const fields = await remapCustomFieldValues(
				tx,
				old.id,
				newId,
				old.projectId,
				target,
			);
			const droppedReleases = await remapIssueReleases(
				tx,
				old.id,
				newId,
				target.id,
			);

			// The history follows the item, and so does who may see it in the feed.
			await tx`
				UPDATE activity_logs SET
					entityId = ${newId},
					metadata = json_set(metadata, '$.projectId', ${target.id})
				WHERE entityType = 'issue' AND entityId = ${old.id}
			`;
			await tx`
				UPDATE activity_logs SET
					metadata = json_set(metadata, '$.issueId', ${newId}, '$.projectId', ${target.id})
				WHERE workspaceId = ${old.workspaceId}
					AND entityType = 'comment'
					AND json_extract(metadata, '$.issueId') = ${old.id}
			`;
			await tx`
				UPDATE activity_logs SET metadata = json_set(metadata, '$.relatedId', ${newId})
				WHERE workspaceId = ${old.workspaceId}
					AND json_extract(metadata, '$.relatedId') = ${old.id}
			`;

			// Keys from earlier moves now lead here too.
			await tx`UPDATE issue_key_redirect SET issueId = ${newId} WHERE issueId = ${old.id}`;
			await tx`
				INSERT INTO issue_key_redirect (oldId, issueId, movedAt)
				VALUES (${old.id}, ${newId}, ${now})
			`;

			// What's still attached to the old row (labels, watchers, inbox and
			// digest rows that couldn't come along) goes with it.
			await tx`DELETE FROM issue WHERE id = ${old.id}`;

			return {
				old,
				issue: row,
				children,
				dropped: fields.dropped,
				droppedReleases,
			};
		});

		const { old, issue, children, dropped, droppedReleases } = moved;
		const event = {
			entityId: issue.id,
			workspaceId: issue.workspaceId,
			actorId: caller.userId,
		};
		eventBus.emit({
			...event,
			type: "issue.moved",
			payload: {
				projectId: issue.projectId,
				title: issue.title,
				field: "project",
				oldValue: old.id,
				newValue: issue.id,
				oldProjectId: old.projectId,
			},
		});
		if (old.assignee && !issue.assignee) {
			eventBus.emit({
				...event,
				type: "issue.assigned",
				payload: {
					projectId: issue.projectId,
					title: issue.title,
					field: "assignee",
					oldValue: old.assignee,
					newValue: null,
					oldName: await displayNameOf(old.assignee),
					newName: null,
				},
			});
		}
		// A note in the timeline for each value the target project had no field for.
		await emitCustomFieldChanges(issue, caller.userId, dropped, "moved");
		emitReleaseChanges(issue, caller.userId, droppedReleases, "moved");
		for (const child of children) {
			eventBus.emit({
				type: "issue.updated",
				entityId: child.id,
				workspaceId: issue.workspaceId,
				actorId: caller.userId,
				payload: {
					projectId: old.projectId,
					title: child.title,
					field: "parent",
					oldValue: old.id,
					newValue: null,
				},
			});
		}

		return {
			...issue,
			labelIds: await labelIdsOfIssue(issue.id),
			customFields: await customFieldValuesOf(issue.id),
			...(await releaseIdsOfIssue(issue.id)),
		};
	});
