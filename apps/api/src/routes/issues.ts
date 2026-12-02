import { Auth } from "@smelp/auth";
import { DB, type IssueCard, type tables } from "@smelp/db";
import type { SQL } from "bun";
import * as v from "valibot";
import {
	readableProjectIds,
	requireIssueRead,
	requireProjectPermission,
	requireWorkspacePermission,
	resolveViewer,
} from "../lib/access";
import { labelIdsByIssue } from "../lib/labels";
import { toPage } from "../lib/pages";
import { base } from "../orpc";

const sql = new DB().sqlite;
const auth = new Auth();

// A description can be 20 KB and no card shows it, so only the item page
// fetches it.
const cardColumns = () => sql`
	issue.id, issue.assignee, issue.state, issue.title, issue.type,
	issue.priority, issue.parentId, issue.moduleId, issue.cycleId,
	issue.dueDate, issue.estimate, issue.rank, issue.workspaceId,
	issue.projectId, issue.createdAt, issue.updatedAt, issue.createdBy,
	issue.updatedBy
`;

// Pages keep each response bounded. A card is about half a kilobyte, so a page
// of a project's items stays near 250 KB.
export const ISSUES_PAGE_SIZE = 500;
export const MY_ISSUES_PAGE_SIZE = 200;

const RankCursor = v.object({ rank: v.string(), id: v.string() });
const UpdatedCursor = v.object({ updatedAt: v.number(), id: v.string() });

export const findIssues = base
	.input(v.object({ projectId: v.string(), after: v.optional(RankCursor) }))
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:read",
			{
				public: true,
			},
		);

		const afterCursor = input.after
			? sql`AND (rank, id) > (${input.after.rank}, ${input.after.id})`
			: sql``;
		const rows = (await sql`
			SELECT ${cardColumns()}
			FROM issue
			WHERE projectId = ${input.projectId}
				${afterCursor}
			ORDER BY rank, id
			LIMIT ${ISSUES_PAGE_SIZE + 1}
		`) as IssueCard[];
		const page = toPage(rows, ISSUES_PAGE_SIZE, ({ rank, id }) => ({
			rank,
			id,
		}));
		const labelIds = await labelIdsByIssue(page.items.map(({ id }) => id));

		return {
			items: page.items.map((issue) => ({
				...issue,
				labelIds: labelIds.get(issue.id) ?? [],
			})),
			next: page.next,
		};
	});

// An item's sub-items, in backlog order. Children always share their parent's
// project, so reading the parent is enough to read them.
export const findChildIssues = base
	.input(v.object({ issueId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireIssueRead(context.headers, input.issueId);

		return (await sql`
			SELECT id, title, type, state
			FROM issue
			WHERE parentId = ${input.issueId}
			ORDER BY rank, id
		`) as Pick<tables["issue"], "id" | "title" | "type" | "state">[];
	});

export const findMyIssues = base
	.input(
		v.object({ workspaceId: v.string(), after: v.optional(UpdatedCursor) }),
	)
	.handler(async ({ input, context }) => {
		const { caller } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);

		// Newest first, so the rest of the list sorts below the cursor.
		const afterCursor = input.after
			? sql`AND (issue.updatedAt, issue.id) < (${input.after.updatedAt}, ${input.after.id})`
			: sql``;
		const rows = (await sql`
			SELECT
				${cardColumns()},
				project.name AS projectName,
				state.name AS stateName,
				state.color AS stateColor
			FROM issue
			JOIN project ON project.id = issue.projectId
			JOIN state ON state.id = issue.state
			JOIN auth_space_member
				ON auth_space_member.spaceId = project.spaceId
				AND auth_space_member.userId = ${caller.userId}
			WHERE issue.workspaceId = ${input.workspaceId}
				AND issue.assignee = ${caller.userId}
				AND project.archivedAt IS NULL
				AND state."group" NOT IN ('completed', 'cancelled')
				${afterCursor}
			ORDER BY issue.updatedAt DESC, issue.id DESC
			LIMIT ${MY_ISSUES_PAGE_SIZE + 1}
		`) as (IssueCard & {
			projectName: string;
			stateName: string;
			stateColor: string;
		})[];
		return toPage(rows, MY_ISSUES_PAGE_SIZE, ({ updatedAt, id }) => ({
			updatedAt,
			id,
		}));
	});

const SEARCH_LIMIT = 50;

// "!" is the escape character, so "%" and "_" in what someone typed match themselves.
const escapeLike = (text: string) => text.replace(/[!%_]/g, "!$&");

export type SearchResult = Pick<
	tables["issue"],
	"id" | "title" | "projectId" | "assignee" | "updatedAt" | "rank"
> & {
	projectName: string;
	stateName: string;
	stateColor: string;
	stateGroup: string;
	assigneeName: string | null;
	assigneeImage: string | null;
	// Archived projects stay searchable, marked so it's clear they're read-only.
	projectArchived: boolean;
};

// Members of a project, in any role, find its issues. Being in the workspace alone
// isn't enough. Instance admins also find public projects' issues, but never a
// private project's unless they're in it: searching shouldn't reach past that.
async function findReadableIssues(
	workspaceId: string,
	userId: string,
	matches: SQL.Query<unknown>,
	orderBy: SQL.Query<unknown> = sql`issue.updatedAt DESC`,
) {
	const isInstanceAdmin = (await auth.isInstanceAdmin(userId)) ? 1 : 0;

	const rows = (await sql`
		SELECT
			issue.id,
			issue.title,
			issue.projectId,
			issue.assignee,
			issue.updatedAt,
			issue.rank,
			project.name AS projectName,
			project.archivedAt IS NOT NULL AS projectArchived,
			state.name AS stateName,
			state.color AS stateColor,
			state."group" AS stateGroup,
			assignee.displayName AS assigneeName,
			assignee.image AS assigneeImage
		FROM issue
		JOIN project ON project.id = issue.projectId
		JOIN state ON state.id = issue.state
		LEFT JOIN auth_user assignee ON assignee.id = issue.assignee
		WHERE project.workspaceId = ${workspaceId}
			AND (
				(${isInstanceAdmin} = 1 AND project.access = 'public')
				OR EXISTS (
					SELECT 1 FROM auth_space_member
					WHERE auth_space_member.spaceId = project.spaceId
						AND auth_space_member.userId = ${userId}
				)
			)
			AND ${matches}
		ORDER BY ${orderBy}
		LIMIT ${SEARCH_LIMIT}
	`) as (Omit<SearchResult, "projectArchived"> & {
		projectArchived: number;
	})[];
	// SQLite answers 0 or 1, which the page would print as text.
	return rows.map(
		(row): SearchResult => ({
			...row,
			projectArchived: row.projectArchived === 1,
		}),
	);
}

export const searchIssues = base
	.input(
		v.object({
			workspaceId: v.string(),
			query: v.pipe(v.string(), v.maxLength(200)),
			projectId: v.optional(v.string()),
			order: v.optional(v.picklist(["updated", "rank"])),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);

		const query = input.query.trim();
		if (query.length < 2) return [];

		const pattern = `%${escapeLike(query)}%`;
		const textMatch = sql`(
			issue.title LIKE ${pattern} ESCAPE '!'
			OR lower(issue.id) = lower(${query})
		)`;
		const matches = input.projectId
			? sql`issue.projectId = ${input.projectId} AND ${textMatch}`
			: textMatch;
		const orderBy =
			input.order === "rank"
				? sql`issue.rank, issue.id`
				: sql`issue.updatedAt DESC`;
		return findReadableIssues(
			input.workspaceId,
			caller.userId,
			matches,
			orderBy,
		);
	});

// Answers in the order asked, leaving out items that are gone or can't be read.
export const findIssuesByIds = base
	.input(
		v.object({
			workspaceId: v.string(),
			ids: v.pipe(
				v.array(v.pipe(v.string(), v.maxLength(200))),
				v.maxLength(SEARCH_LIMIT),
			),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);
		if (input.ids.length === 0) return [];

		const issues = await findReadableIssues(
			input.workspaceId,
			caller.userId,
			sql`issue.id IN ${sql(input.ids)}`,
		);
		const byId = new Map(issues.map((issue) => [issue.id, issue]));
		return [...new Set(input.ids)].flatMap((id) => byId.get(id) ?? []);
	});

const RESOLVE_KEYS_LIMIT = 100;

export type WorkItemKeyLink = Pick<
	tables["issue"],
	"id" | "title" | "workspaceId"
> & {
	stateName: string;
	stateColor: string;
};

// A key the viewer can't read is left out just like one that doesn't exist, so
// this can't be used to find out what a private project holds.
export const resolveIssueKeys = base
	.input(
		v.object({
			keys: v.pipe(
				v.array(v.pipe(v.string(), v.maxLength(32))),
				v.maxLength(RESOLVE_KEYS_LIMIT),
			),
		}),
	)
	.handler(async ({ input, context }): Promise<WorkItemKeyLink[]> => {
		const viewer = await resolveViewer(context.headers);
		if (input.keys.length === 0) return [];

		const rows = (await sql`
			SELECT
				issue.id,
				issue.title,
				issue.workspaceId,
				issue.projectId,
				state.name AS stateName,
				state.color AS stateColor
			FROM issue
			JOIN state ON state.id = issue.state
			WHERE issue.id IN ${sql(input.keys)}
		`) as (WorkItemKeyLink & Pick<tables["issue"], "projectId">)[];

		const readable = await readableProjectIds(
			viewer,
			rows.map((row) => row.projectId),
		);
		return rows
			.filter((row) => readable.has(row.projectId))
			.map(({ projectId: _, ...link }) => link);
	});
