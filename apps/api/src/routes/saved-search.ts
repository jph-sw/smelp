import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireUser, requireWorkspacePermission } from "../lib/access";
import { base } from "../orpc";

const sql = new DB().sqlite;

const NonEmpty = v.pipe(v.string(), v.minLength(1));
const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60));
// The same bound as issues.search, which runs it. It isn't parsed here, so a
// saved search keeps working as the search language grows.
const Query = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200));

export type SavedSearch = tables["saved_search"] & {
	/** Whether the viewer may rename, share or delete it. */
	canEdit: boolean;
};

// A personal search belongs to whoever saved it. A shared one may also be
// changed by the workspace's admins.
async function requireEditableSearch(headers: Headers, id: string) {
	const caller = await requireUser(headers);
	const search = (await sql`SELECT * FROM saved_search WHERE id = ${id}`)[0] as
		| tables["saved_search"]
		| undefined;
	if (!search || (search.shared === 0 && search.userId !== caller.userId)) {
		throw new ORPCError("NOT_FOUND");
	}
	await requireWorkspacePermission(headers, search.workspaceId, "space:read");
	if (search.userId !== caller.userId) {
		await requireWorkspacePermission(
			headers,
			search.workspaceId,
			"space:update",
		);
	}
	return search;
}

// Sharing puts the search in front of the whole workspace, so it takes someone
// who can change the workspace's work, not a guest.
const requireCanShare = (headers: Headers, workspaceId: string) =>
	requireWorkspacePermission(headers, workspaceId, "content:write");

/** The searches the caller sees in a workspace: their own and every shared one. */
export const findSavedSearches = base
	.input(v.object({ workspaceId: v.string() }))
	.handler(async ({ input, context }): Promise<SavedSearch[]> => {
		const { caller, access } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);
		const isAdmin = access.kind === "instanceAdmin" || access.role === "admin";
		const rows = (await sql`
			SELECT * FROM saved_search
			WHERE workspaceId = ${input.workspaceId}
				AND (shared = 1 OR userId = ${caller.userId})
			ORDER BY name COLLATE NOCASE, id
		`) as tables["saved_search"][];
		return rows.map((row) => ({
			...row,
			canEdit: row.userId === caller.userId || isAdmin,
		}));
	});

export const createSavedSearch = base
	.input(
		v.object({
			workspaceId: NonEmpty,
			name: Name,
			query: Query,
			shared: v.boolean(),
		}),
	)
	.handler(async ({ input, context }): Promise<SavedSearch> => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);
		if (input.shared) await requireCanShare(context.headers, workspace.id);

		const now = Date.now();
		const row: tables["saved_search"] = {
			id: crypto.randomUUID(),
			workspaceId: workspace.id,
			userId: caller.userId,
			name: input.name,
			query: input.query,
			shared: input.shared ? 1 : 0,
			createdAt: now,
			updatedAt: now,
		};
		await sql`INSERT INTO saved_search ${sql(row)}`;
		return { ...row, canEdit: true };
	});

export const updateSavedSearch = base
	.input(
		v.object({
			id: NonEmpty,
			name: v.optional(Name),
			query: v.optional(Query),
			shared: v.optional(v.boolean()),
		}),
	)
	.handler(async ({ input, context }): Promise<SavedSearch> => {
		const search = await requireEditableSearch(context.headers, input.id);
		if (input.shared === true && search.shared === 0) {
			await requireCanShare(context.headers, search.workspaceId);
		}

		// Only the fields the caller sent are written, so two changes to different
		// fields made at the same moment both stay.
		const set = (field: "name" | "query" | "shared") =>
			input[field] === undefined ? 0 : 1;
		const written = (await sql`
			UPDATE saved_search SET
				name = CASE WHEN ${set("name")} = 1 THEN ${input.name ?? null} ELSE name END,
				query = CASE WHEN ${set("query")} = 1 THEN ${input.query ?? null} ELSE query END,
				shared = CASE WHEN ${set("shared")} = 1 THEN ${input.shared ? 1 : 0} ELSE shared END,
				updatedAt = ${Date.now()}
			WHERE id = ${search.id}
			RETURNING *
		`) as tables["saved_search"][];
		const row = written[0];
		if (!row) throw new ORPCError("NOT_FOUND");
		return { ...row, canEdit: true };
	});

export const deleteSavedSearch = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const search = await requireEditableSearch(context.headers, input.id);
		const deleted =
			await sql`DELETE FROM saved_search WHERE id = ${search.id} RETURNING id`;
		if (deleted.length === 0) throw new ORPCError("NOT_FOUND");
		return { id: search.id };
	});
