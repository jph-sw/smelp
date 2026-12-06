import { ORPCError } from "@orpc/server";
import { Auth } from "@smelp/auth";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { base } from "../orpc";

const sql = new DB().sqlite;
const auth = new Auth();

const NonEmpty = v.pipe(v.string(), v.minLength(1));
const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60));
const Param = v.pipe(v.string(), v.maxLength(200));
const ParamList = v.pipe(v.array(Param), v.maxLength(100));

// The board's URL search. The web app parses it again when a view opens, so this
// only bounds what gets stored: the known keys, as text or lists of text.
const Search = v.object({
	q: v.optional(Param),
	assignee: v.optional(ParamList),
	label: v.optional(ParamList),
	state: v.optional(Param),
	type: v.optional(Param),
	priority: v.optional(Param),
	cycle: v.optional(Param),
	module: v.optional(Param),
	release: v.optional(ParamList),
	due: v.optional(Param),
	view: v.optional(Param),
	sort: v.optional(Param),
	group: v.optional(Param),
	// Custom field filters, by field id, and the custom field columns shown.
	fields: v.optional(
		v.pipe(
			v.record(Param, ParamList),
			v.check(
				(fields) => Object.keys(fields).length <= 100,
				"Filter by at most 100 fields.",
			),
		),
	),
	columns: v.optional(ParamList),
});
type Search = v.InferOutput<typeof Search>;

export type SavedView = Omit<tables["saved_view"], "search"> & {
	search: Search;
	/** Whether the viewer may rename, change or delete it. */
	canEdit: boolean;
};

const present = (row: tables["saved_view"], canEdit: boolean): SavedView => ({
	...row,
	search: JSON.parse(row.search) as Search,
	canEdit,
});

// A personal view belongs to whoever saved it. A shared one may also be changed
// by the project's admins, like the project's labels and states.
async function requireEditableView(headers: Headers, id: string) {
	const caller = await requireUser(headers);
	const view = (await sql`SELECT * FROM saved_view WHERE id = ${id}`)[0] as
		| tables["saved_view"]
		| undefined;
	if (!view || (view.shared === 0 && view.userId !== caller.userId)) {
		throw new ORPCError("NOT_FOUND");
	}
	await requireProjectPermission(headers, view.projectId, "space:read");
	if (view.userId !== caller.userId) {
		await requireProjectPermission(headers, view.projectId, "space:update", {
			allowArchived: true,
		});
	}
	return { caller, view };
}

// Sharing puts the view in front of the whole project, so it takes someone who
// can change the project's work, not a guest.
const requireCanShare = (headers: Headers, projectId: string) =>
	requireProjectPermission(headers, projectId, "content:write");

/** The views the caller sees in a workspace's projects: their own and every shared one, in projects they belong to. */
export const findSavedViews = base
	.input(v.object({ workspaceId: v.string() }))
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		const isInstanceAdmin = await auth.isInstanceAdmin(caller.userId);
		const rows = (await sql`
			SELECT saved_view.*, auth_space_member.role AS role
			FROM saved_view
			JOIN project ON project.id = saved_view.projectId
			LEFT JOIN auth_space_member
				ON auth_space_member.spaceId = project.spaceId
				AND auth_space_member.userId = ${caller.userId}
			WHERE project.workspaceId = ${input.workspaceId}
				AND (saved_view.shared = 1 OR saved_view.userId = ${caller.userId})
				AND (auth_space_member.id IS NOT NULL OR ${isInstanceAdmin ? 1 : 0} = 1)
			ORDER BY saved_view.name COLLATE NOCASE, saved_view.id
		`) as (tables["saved_view"] & {
			role: tables["auth_space_member"]["role"] | null;
		})[];
		return rows.map(({ role, ...row }) =>
			present(
				row,
				row.userId === caller.userId || isInstanceAdmin || role === "admin",
			),
		);
	});

export const createSavedView = base
	.input(
		v.object({
			projectId: NonEmpty,
			name: Name,
			shared: v.boolean(),
			search: Search,
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		const { project } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:read",
		);
		if (input.shared) await requireCanShare(context.headers, project.id);

		const now = Date.now();
		const row: tables["saved_view"] = {
			id: crypto.randomUUID(),
			projectId: project.id,
			userId: caller.userId,
			name: input.name,
			shared: input.shared ? 1 : 0,
			search: JSON.stringify(input.search),
			createdAt: now,
			updatedAt: now,
		};
		await sql`INSERT INTO saved_view ${sql(row)}`;
		return present(row, true);
	});

export const updateSavedView = base
	.input(
		v.object({
			id: NonEmpty,
			name: v.optional(Name),
			shared: v.optional(v.boolean()),
			search: v.optional(Search),
		}),
	)
	.handler(async ({ input, context }) => {
		const { view } = await requireEditableView(context.headers, input.id);
		if (input.shared === true && view.shared === 0) {
			await requireCanShare(context.headers, view.projectId);
		}

		// Only the fields the caller sent are written, so two changes to different
		// fields made at the same moment both stay.
		const set = (field: "name" | "shared" | "search") =>
			input[field] === undefined ? 0 : 1;
		const written = (await sql`
			UPDATE saved_view SET
				name = CASE WHEN ${set("name")} = 1 THEN ${input.name ?? null} ELSE name END,
				shared = CASE WHEN ${set("shared")} = 1 THEN ${input.shared ? 1 : 0} ELSE shared END,
				search = CASE WHEN ${set("search")} = 1 THEN ${input.search === undefined ? null : JSON.stringify(input.search)} ELSE search END,
				updatedAt = ${Date.now()}
			WHERE id = ${view.id}
			RETURNING *
		`) as tables["saved_view"][];
		const row = written[0];
		if (!row) throw new ORPCError("NOT_FOUND");
		return present(row, true);
	});

export const deleteSavedView = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { view } = await requireEditableView(context.headers, input.id);
		const deleted =
			await sql`DELETE FROM saved_view WHERE id = ${view.id} RETURNING id`;
		if (deleted.length === 0) throw new ORPCError("NOT_FOUND");
		return { id: view.id };
	});
