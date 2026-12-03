import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { freezeCompleted } from "../lib/cycle-snapshot";
import { toPage } from "../lib/pages";
import { TRASH_DAYS } from "../lib/trash";
import { base } from "../orpc";

const sql = new DB().sqlite;

export const TRASH_PAGE_SIZE = 100;

export type TrashedIssue = Pick<tables["issue"], "id" | "title" | "type"> & {
	deletedAt: number;
	deletedByName: string | null;
	/** When the item is deleted for good, unless it's restored first. */
	purgeAt: number;
};

// A project's deleted items, newest first. Only people who can edit the project
// can restore, so only they see the trash.
export const findTrashedIssues = base
	.input(
		v.object({
			projectId: v.string(),
			after: v.optional(v.object({ deletedAt: v.number(), id: v.string() })),
		}),
	)
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"content:write",
		);
		const afterCursor = input.after
			? sql`AND (issue.deletedAt, issue.id) < (${input.after.deletedAt}, ${input.after.id})`
			: sql``;
		const rows = (await sql`
			SELECT
				issue.id, issue.title, issue.type, issue.deletedAt,
				deleter.displayName AS deletedByName
			FROM issue
			LEFT JOIN auth_user deleter ON deleter.id = issue.deletedBy
			WHERE issue.projectId = ${input.projectId}
				AND issue.deletedAt IS NOT NULL
				${afterCursor}
			ORDER BY issue.deletedAt DESC, issue.id DESC
			LIMIT ${TRASH_PAGE_SIZE + 1}
		`) as Omit<TrashedIssue, "purgeAt">[];
		const page = toPage(rows, TRASH_PAGE_SIZE, ({ deletedAt, id }) => ({
			deletedAt,
			id,
		}));
		return {
			items: page.items.map(
				(row): TrashedIssue => ({
					...row,
					purgeAt: row.deletedAt + TRASH_DAYS * 24 * 60 * 60 * 1000,
				}),
			),
			next: page.next,
		};
	});

// Brings an item back from the trash where it was, with its comments, links,
// files, labels and relations. A parent that's in the trash itself isn't brought
// back with it, so the item comes back as a top-level item instead.
export const restoreIssue = base
	.input(v.object({ id: v.string() }))
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		const found = (
			await sql`SELECT projectId FROM issue WHERE id = ${input.id} AND deletedAt IS NOT NULL`
		)[0] as Pick<tables["issue"], "projectId"> | undefined;
		if (!found) throw new ORPCError("NOT_FOUND");
		await requireProjectPermission(
			context.headers,
			found.projectId,
			"content:write",
		);

		const issue = await sql.begin("IMMEDIATE", async (tx) => {
			const [item] = (await tx`
				SELECT * FROM issue WHERE id = ${input.id} AND deletedAt IS NOT NULL
			`) as tables["issue"][];
			if (!item) throw new ORPCError("NOT_FOUND");
			await freezeCompleted(tx, [item.cycleId]);
			const parentLive =
				item.parentId !== null &&
				(
					await tx`
						SELECT 1 FROM issue WHERE id = ${item.parentId} AND deletedAt IS NULL
					`
				).length > 0;
			const [restored] = (await tx`
				UPDATE issue SET
					deletedAt = NULL,
					deletedBy = NULL,
					parentId = ${parentLive ? item.parentId : null},
					updatedAt = ${Date.now()},
					updatedBy = ${caller.userId}
				WHERE id = ${item.id}
				RETURNING *
			`) as tables["issue"][];
			return restored as tables["issue"];
		});

		eventBus.emit({
			type: "issue.restored",
			entityId: issue.id,
			workspaceId: issue.workspaceId,
			actorId: caller.userId,
			payload: { title: issue.title, projectId: issue.projectId },
		});

		return issue;
	});
