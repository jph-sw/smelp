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
import { Day } from "../lib/day";
import { movedIssueIds } from "../lib/issue-redirect";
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

type MyIssue = IssueCard & {
	projectName: string;
	stateName: string;
	stateColor: string;
};

// Open items, in projects the caller is still a member of and that aren't
// archived, narrowed by `whose`.
const myOpenIssues = (
	workspaceId: string,
	userId: string,
	whose: SQL.Query<unknown>,
	tail: SQL.Query<unknown>,
) => sql`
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
		AND auth_space_member.userId = ${userId}
	WHERE issue.workspaceId = ${workspaceId}
		AND project.archivedAt IS NULL
		AND state."group" NOT IN ('completed', 'cancelled')
		AND ${whose}
		${tail}
`;

const isWatching = (userId: string) => sql`EXISTS (
	SELECT 1 FROM issue_watcher
	WHERE issue_watcher.issueId = issue.id AND issue_watcher.userId = ${userId}
)`;

const MY_ISSUE_LISTS = ["assigned", "created", "watching"] as const;

export const findMyIssues = base
	.input(
		v.object({
			workspaceId: v.string(),
			list: v.optional(v.picklist(MY_ISSUE_LISTS), "assigned"),
			after: v.optional(UpdatedCursor),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);

		const whose = {
			assigned: sql`issue.assignee = ${caller.userId}`,
			created: sql`issue.createdBy = ${caller.userId}`,
			// Filing or being assigned an item watches it, so those two lists would
			// swamp this one. It keeps to items someone else filed and owns.
			watching: sql`${isWatching(caller.userId)}
				AND issue.assignee IS NOT ${caller.userId}
				AND issue.createdBy IS NOT ${caller.userId}`,
		}[input.list];
		// Newest first, so the rest of the list sorts below the cursor.
		const afterCursor = input.after
			? sql`AND (issue.updatedAt, issue.id) < (${input.after.updatedAt}, ${input.after.id})`
			: sql``;
		const rows = (await myOpenIssues(
			input.workspaceId,
			caller.userId,
			whose,
			sql`${afterCursor}
			ORDER BY issue.updatedAt DESC, issue.id DESC
			LIMIT ${MY_ISSUES_PAGE_SIZE + 1}`,
		)) as MyIssue[];
		return toPage(rows, MY_ISSUES_PAGE_SIZE, ({ updatedAt, id }) => ({
			updatedAt,
			id,
		}));
	});

const DueCursor = v.object({ dueDate: v.string(), id: v.string() });

// Open items the caller is assigned to, filed or watches that are due on or
// before `dueBy`, overdue ones included. The caller sends `dueBy` because
// "today" is their own calendar day, not the server's.
export const findMyDueIssues = base
	.input(
		v.object({
			workspaceId: v.string(),
			dueBy: Day,
			after: v.optional(DueCursor),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);

		const afterCursor = input.after
			? sql`AND (issue.dueDate, issue.id) > (${input.after.dueDate}, ${input.after.id})`
			: sql``;
		const rows = (await myOpenIssues(
			input.workspaceId,
			caller.userId,
			sql`issue.dueDate IS NOT NULL
				AND issue.dueDate <= ${input.dueBy}
				AND (
					issue.assignee = ${caller.userId}
					OR issue.createdBy = ${caller.userId}
					OR ${isWatching(caller.userId)}
				)`,
			sql`${afterCursor}
			ORDER BY issue.dueDate, issue.id
			LIMIT ${MY_ISSUES_PAGE_SIZE + 1}`,
		)) as MyIssue[];
		return toPage(rows, MY_ISSUES_PAGE_SIZE, ({ dueDate, id }) => ({
			dueDate: dueDate as string,
			id,
		}));
	});

const SEARCH_LIMIT = 50;

// "!" is the escape character, so "%" and "_" in what someone typed match themselves.
const escapeLike = (text: string) => text.replace(/[!%_]/g, "!$&");

// Each word becomes a quoted prefix, so "log in" finds "login page" and nothing
// typed is read as FTS5 syntax. Words are what the unicode61 tokenizer keeps:
// letters, digits and combining marks.
function ftsQuery(text: string): string | null {
	const words = text.match(/[\p{L}\p{N}\p{M}]+/gu);
	return words ? words.map((word) => `"${word}"*`).join(" ") : null;
}

export type SearchMatch =
	| { field: "key" | "title" }
	| { field: "description" | "comment"; snippet: string };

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
	join: SQL.Query<unknown> = sql``,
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
		${join}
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

// snippet() marks matched words with these, which tells which column matched.
const HIT_START = "\u0002";
const HIT_END = "\u0003";

// The snippet is cut from Markdown, so links, mentions and emphasis are reduced
// to their words. A construct cut off at either end loses its punctuation too.
// A result shows one truncated line, so at most three words lead up to the
// first match.
function plainSnippet(text: string): string {
	const start = text.indexOf(HIT_START);
	const before = text.slice(0, Math.max(start, 0)).split(/\s+/);
	const lead =
		before.length > 4 ? `…${before.slice(-4).join(" ")}` : before.join(" ");
	return (lead + text.slice(Math.max(start, 0)))
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\]\([^)\s]*\)?/g, "")
		.replace(new RegExp(`[${HIT_START}${HIT_END}*_\`#>|~[\\]]`, "g"), "")
		.replace(/\s+/g, " ")
		.trim();
}

async function issuesMatching(
	match: string,
	ids: string[],
): Promise<{ issueId: string; description: string; comments: string }[]> {
	if (ids.length === 0) return [];
	return (await sql`
		SELECT
			r.issueId,
			snippet(issue_search, 1, ${HIT_START}, ${HIT_END}, '…', 12) AS description,
			snippet(issue_search, 2, ${HIT_START}, ${HIT_END}, '…', 12) AS comments
		FROM issue_search
		JOIN issue_search_row r ON r.id = issue_search.rowid
		WHERE issue_search MATCH ${match} AND r.issueId IN ${sql(ids)}
	`) as { issueId: string; description: string; comments: string }[];
}

// Where each result matched. The key and the title win over the description,
// and the description over a comment.
async function searchMatches(
	issues: SearchResult[],
	query: string,
	match: string | null,
): Promise<(SearchResult & { match: SearchMatch })[]> {
	const ids = issues.map(({ id }) => id);
	const titleHits = new Set(
		match
			? (await issuesMatching(`title : (${match})`, ids)).map((r) => r.issueId)
			: [],
	);
	const snippets = new Map(
		match
			? (await issuesMatching(match, ids)).map((row) => [row.issueId, row])
			: [],
	);

	const lowerQuery = query.toLowerCase();
	return issues.map((issue) => {
		const snippet = snippets.get(issue.id);
		const found: SearchMatch =
			issue.id.toLowerCase() === lowerQuery
				? { field: "key" }
				: titleHits.has(issue.id) ||
						issue.title.toLowerCase().includes(lowerQuery) ||
						!snippet
					? { field: "title" }
					: snippet.description.includes(HIT_START)
						? {
								field: "description",
								snippet: plainSnippet(snippet.description),
							}
						: { field: "comment", snippet: plainSnippet(snippet.comments) };
		return { ...issue, match: found };
	});
}

// Finds an exact key, a title containing the text, or the text's words anywhere
// in an item's title, description or comments. By default the key comes first,
// then title matches, each ranked by bm25 and then by the newest change.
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
		const match = ftsQuery(query);
		// A moved item's old key finds it too.
		const isKey = sql`(lower(issue.id) = lower(${query})
			OR issue.id IN (
				SELECT issueId FROM issue_key_redirect WHERE lower(oldId) = lower(${query})
			))`;
		const titleLike = sql`issue.title LIKE ${pattern} ESCAPE '!'`;
		// bm25 weighs a word in the title ten times one in a comment. Lower is better.
		const hits = match
			? sql`LEFT JOIN (
					SELECT r.issueId, bm25(issue_search, 10.0, 2.0, 1.0) AS score
					FROM issue_search
					JOIN issue_search_row r ON r.id = issue_search.rowid
					WHERE issue_search MATCH ${match}
				) hit ON hit.issueId = issue.id
				LEFT JOIN (
					SELECT r.issueId
					FROM issue_search
					JOIN issue_search_row r ON r.id = issue_search.rowid
					WHERE issue_search MATCH ${`title : (${match})`}
				) title_hit ON title_hit.issueId = issue.id`
			: sql``;
		const textMatch = match
			? sql`(${isKey} OR ${titleLike} OR hit.issueId IS NOT NULL)`
			: sql`(${isKey} OR ${titleLike})`;
		const matches = input.projectId
			? sql`issue.projectId = ${input.projectId} AND ${textMatch}`
			: textMatch;
		const orderBy =
			input.order === "rank"
				? sql`issue.rank, issue.id`
				: match
					? sql`${isKey} DESC,
						(${titleLike} OR title_hit.issueId IS NOT NULL) DESC,
						hit.score IS NULL, hit.score,
						issue.updatedAt DESC`
					: sql`${isKey} DESC, issue.updatedAt DESC`;
		const issues = await findReadableIssues(
			input.workspaceId,
			caller.userId,
			matches,
			orderBy,
			hits,
		);
		return searchMatches(issues, query, match);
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

		// An old key of a moved item links to it too, under the key in the text.
		const moved = await movedIssueIds(input.keys);
		const found = (await sql`
			SELECT
				issue.id,
				issue.title,
				issue.workspaceId,
				issue.projectId,
				state.name AS stateName,
				state.color AS stateColor
			FROM issue
			JOIN state ON state.id = issue.state
			WHERE issue.id IN ${sql([...new Set([...input.keys, ...moved.values()])])}
		`) as (WorkItemKeyLink & Pick<tables["issue"], "projectId">)[];
		const byId = new Map(found.map((row) => [row.id, row]));
		const rows = input.keys.flatMap((key) => {
			const row = byId.get(moved.get(key) ?? key);
			return row ? [{ ...row, id: key }] : [];
		});

		const readable = await readableProjectIds(
			viewer,
			rows.map((row) => row.projectId),
		);
		return rows
			.filter((row) => readable.has(row.projectId))
			.map(({ projectId: _, ...link }) => link);
	});
