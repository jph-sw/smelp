import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { freezeCompleted } from "../lib/cycle-snapshot";
import { toPage } from "../lib/pages";
import { purgeTrashedIssue, TRASH_DAYS } from "../lib/trash";
import { base } from "../orpc";
import { MAX_BULK_ITEMS } from "./issue-bulk";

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

// Brings items back from the trash where they were, with their comments, links,
// files, labels and relations. An item whose parent stays in the trash comes back
// as a top-level item. Restored together, a parent and its sub-items stay as they
// were.
async function restore(projectId: string, ids: string[], userId: string) {
	const restored = await sql.begin("IMMEDIATE", async (tx) => {
		const items = (await tx`
			SELECT * FROM issue
			WHERE id IN ${tx(ids)} AND projectId = ${projectId}
				AND deletedAt IS NOT NULL
		`) as tables["issue"][];
		if (items.length !== ids.length) throw new ORPCError("NOT_FOUND");
		await freezeCompleted(
			tx,
			items.map((item) => item.cycleId),
		);
		const parentIds = [
			...new Set(items.flatMap((item) => item.parentId ?? [])),
		];
		const live = new Set(ids);
		if (parentIds.length > 0) {
			const parents = (await tx`
				SELECT id FROM issue WHERE id IN ${tx(parentIds)} AND deletedAt IS NULL
			`) as Pick<tables["issue"], "id">[];
			for (const parent of parents) live.add(parent.id);
		}
		const now = Date.now();
		const rows: tables["issue"][] = [];
		for (const item of items) {
			const [row] = (await tx`
				UPDATE issue SET
					deletedAt = NULL,
					deletedBy = NULL,
					parentId = ${item.parentId && live.has(item.parentId) ? item.parentId : null},
					updatedAt = ${now},
					updatedBy = ${userId}
				WHERE id = ${item.id}
				RETURNING *
			`) as tables["issue"][];
			if (row) rows.push(row);
		}
		return rows;
	});

	for (const issue of restored) {
		eventBus.emit({
			type: "issue.restored",
			entityId: issue.id,
			workspaceId: issue.workspaceId,
			actorId: userId,
			payload: { title: issue.title, projectId: issue.projectId },
		});
	}
	return restored;
}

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
		const [issue] = await restore(found.projectId, [input.id], caller.userId);
		if (!issue) throw new ORPCError("NOT_FOUND");
		return issue;
	});

// Deletes a trashed item for good right away, with its comments, links and files,
// for something that shouldn't wait 30 days, like a leaked secret. Restoring is
// for anyone who can edit, but only project admins may destroy.
export const purgeIssue = base
	.input(v.object({ id: v.string() }))
	.handler(async ({ input, context }) => {
		const found = (
			await sql`SELECT projectId FROM issue WHERE id = ${input.id} AND deletedAt IS NOT NULL`
		)[0] as Pick<tables["issue"], "projectId"> | undefined;
		if (!found) throw new ORPCError("NOT_FOUND");
		await requireProjectPermission(
			context.headers,
			found.projectId,
			"space:update",
		);
		if (!(await purgeTrashedIssue(found.projectId, input.id))) {
			throw new ORPCError("NOT_FOUND");
		}
		return { id: input.id };
	});

// Undoes a bulk delete: the items come back together, sub-items under their
// parents.
export const bulkRestoreIssues = base
	.input(
		v.object({
			projectId: v.pipe(v.string(), v.minLength(1)),
			ids: v.pipe(
				v.array(v.pipe(v.string(), v.minLength(1))),
				v.minLength(1),
				v.maxLength(MAX_BULK_ITEMS),
			),
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"content:write",
		);
		const restored = await restore(
			input.projectId,
			[...new Set(input.ids)],
			caller.userId,
		);
		return { restored: restored.length };
	});
