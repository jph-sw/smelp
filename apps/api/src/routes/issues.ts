import { ORPCError } from "@orpc/server";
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
	type Viewer,
} from "../lib/access";
import { fieldConditions, fieldMatchError } from "../lib/custom-field-search";
import { customFieldValuesOfIssues } from "../lib/custom-field-values";
import { Day } from "../lib/day";
import { isInstancePublic } from "../lib/instance";
import { movedIssueIds } from "../lib/issue-redirect";
import { releaseIdsByIssue } from "../lib/issue-releases";
import { labelIdsByIssue } from "../lib/labels";
import { toPage } from "../lib/pages";
import {
	addFilter,
	type DateBound,
	type EstimateBound,
	emptyFilters,
	parseSearchQuery,
	type SearchFilters,
	type SearchNode,
	type SearchSort,
} from "../lib/search-query";
import { awaitingApprovalOf } from "../lib/workflow-approval";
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
		const { viewer } = await requireProjectPermission(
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
				AND deletedAt IS NULL
				${afterCursor}
			ORDER BY rank, id
			LIMIT ${ISSUES_PAGE_SIZE + 1}
		`) as IssueCard[];
		const page = toPage(rows, ISSUES_PAGE_SIZE, ({ rank, id }) => ({
			rank,
			id,
		}));
		const ids = page.items.map(({ id }) => id);
		const [labelIds, blockers, subItems, customFields, releases] =
			await Promise.all([
				labelIdsByIssue(ids),
				openBlockersByIssue(ids, viewer),
				subItemProgressByIssue(ids),
				customFieldValuesOfIssues(ids),
				releaseIdsByIssue(ids),
			]);

		return {
			items: page.items.map((issue) => ({
				...issue,
				labelIds: labelIds.get(issue.id) ?? [],
				blockedBy: blockers.get(issue.id) ?? [],
				subItems: subItems.get(issue.id) ?? null,
				customFields: customFields.get(issue.id) ?? {},
				fixReleaseIds: releases.get(issue.id)?.fixReleaseIds ?? [],
				affectsReleaseIds: releases.get(issue.id)?.affectsReleaseIds ?? [],
			})),
			next: page.next,
		};
	});

export type Blocker = Pick<tables["issue"], "id" | "title">;

// The open items blocking each open item, oldest relation first. As in Insights,
// a blocker that is done or cancelled no longer counts, and a done item isn't
// blocked. Blockers in projects the viewer can't read are left out.
async function openBlockersByIssue(issueIds: string[], viewer: Viewer) {
	const byIssue = new Map<string, Blocker[]>();
	if (issueIds.length === 0) return byIssue;
	const rows = (await sql`
		SELECT r.targetId, blocker.id, blocker.title, blocker.projectId
		FROM issue_relation r
		JOIN issue blocker ON blocker.id = r.sourceId
		JOIN state blocker_state ON blocker_state.id = blocker.state
		JOIN issue blocked ON blocked.id = r.targetId
		JOIN state blocked_state ON blocked_state.id = blocked.state
		WHERE r.type = 'blocks'
			AND r.targetId IN ${sql(issueIds)}
			AND blocker_state."group" NOT IN ('completed', 'cancelled')
			AND blocked_state."group" NOT IN ('completed', 'cancelled')
		ORDER BY r.createdAt, r.rowid
	`) as (Blocker & { targetId: string; projectId: string })[];
	const readable = await readableProjectIds(
		viewer,
		rows.map((row) => row.projectId),
	);
	for (const { targetId, id, title, projectId } of rows) {
		if (!readable.has(projectId)) continue;
		const blockers = byIssue.get(targetId) ?? [];
		blockers.push({ id, title });
		byIssue.set(targetId, blockers);
	}
	return byIssue;
}

export type SubItemProgress = { done: number; total: number };

// How many of each item's sub-items are done, for items that have any. As on
// the item's page, cancelled counts as done, and deleted sub-items don't count.
// Children share their parent's project, so the board's reader can see them.
async function subItemProgressByIssue(issueIds: string[]) {
	const byIssue = new Map<string, SubItemProgress>();
	if (issueIds.length === 0) return byIssue;
	const rows = (await sql`
		SELECT
			child.parentId,
			COUNT(*) AS total,
			SUM(state."group" IN ('completed', 'cancelled')) AS done
		FROM issue child
		JOIN state ON state.id = child.state
		WHERE child.parentId IN ${sql(issueIds)} AND child.deletedAt IS NULL
		GROUP BY child.parentId
	`) as (SubItemProgress & { parentId: string })[];
	for (const { parentId, done, total } of rows) {
		byIssue.set(parentId, { done, total });
	}
	return byIssue;
}

// An item's sub-items, in backlog order. Children always share their parent's
// project, so reading the parent is enough to read them.
export const findChildIssues = base
	.input(v.object({ issueId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireIssueRead(context.headers, input.issueId);

		return (await sql`
			SELECT id, title, type, state
			FROM issue
			WHERE parentId = ${input.issueId} AND deletedAt IS NULL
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
		AND issue.deletedAt IS NULL
		AND project.archivedAt IS NULL
		AND state."group" NOT IN ('completed', 'cancelled')
		AND ${whose}
		${tail}
`;

const isWatching = (userId: string) => sql`EXISTS (
	SELECT 1 FROM issue_watcher
	WHERE issue_watcher.issueId = issue.id AND issue_watcher.userId = ${userId}
)`;

export const MY_ISSUE_LISTS = ["assigned", "created", "watching"] as const;

/** A page of the user's open items on one My work list, newest first. */
export async function findMyIssuePage(
	userId: string,
	workspaceId: string,
	list: (typeof MY_ISSUE_LISTS)[number],
	options: { after?: v.InferOutput<typeof UpdatedCursor>; limit?: number } = {},
) {
	const limit = options.limit ?? MY_ISSUES_PAGE_SIZE;
	const whose = {
		assigned: sql`issue.assignee = ${userId}`,
		created: sql`issue.createdBy = ${userId}`,
		// Filing or being assigned an item watches it, so those two lists would
		// swamp this one. It keeps to items someone else filed and owns.
		watching: sql`${isWatching(userId)}
			AND issue.assignee IS NOT ${userId}
			AND issue.createdBy IS NOT ${userId}`,
	}[list];
	// Newest first, so the rest of the list sorts below the cursor.
	const afterCursor = options.after
		? sql`AND (issue.updatedAt, issue.id) < (${options.after.updatedAt}, ${options.after.id})`
		: sql``;
	const rows = (await myOpenIssues(
		workspaceId,
		userId,
		whose,
		sql`${afterCursor}
		ORDER BY issue.updatedAt DESC, issue.id DESC
		LIMIT ${limit + 1}`,
	)) as MyIssue[];
	return toPage(rows, limit, ({ updatedAt, id }) => ({ updatedAt, id }));
}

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
		return findMyIssuePage(caller.userId, input.workspaceId, input.list, {
			after: input.after,
		});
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
// With no userId, the reader is outside the workspace: they find only public
// projects' issues, and only while the workspace and the instance are public.
// Returned in an object: a bare query is a thenable, so awaiting it would run it.
async function readableProject(workspaceId: string, userId: string | null) {
	if (userId === null) {
		const instancePublic = (await isInstancePublic()) ? 1 : 0;
		return {
			readable: sql`project.workspaceId = ${workspaceId}
			AND project.access = 'public'
			AND ${instancePublic} = 1
			AND EXISTS (
				SELECT 1 FROM workspace
				WHERE workspace.id = project.workspaceId AND workspace.public = 1
			)`,
		};
	}
	const isInstanceAdmin = (await auth.isInstanceAdmin(userId)) ? 1 : 0;
	return {
		readable: sql`project.workspaceId = ${workspaceId}
		AND (
			(${isInstanceAdmin} = 1 AND project.access = 'public')
			OR EXISTS (
				SELECT 1 FROM auth_space_member
				WHERE auth_space_member.spaceId = project.spaceId
					AND auth_space_member.userId = ${userId}
			)
		)`,
	};
}

async function findReadableIssues(
	readable: SQL.Query<unknown>,
	matches: SQL.Query<unknown>,
	orderBy: SQL.Query<unknown> = sql`issue.updatedAt DESC`,
	join: SQL.Query<unknown> = sql``,
) {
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
		WHERE ${readable}
			AND issue.deletedAt IS NULL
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

const FINISHED = sql`state."group" IN ('completed', 'cancelled')`;
const NO_ASSIGNEE = ["none", "unassigned"];
const NO_VALUE = ["none"];
const DAY_MS = 24 * 60 * 60 * 1000;

// Days are whole UTC days; timestamps are milliseconds.
function onDay(column: SQL.Query<unknown>, { op, day }: DateBound) {
	const start = Date.parse(`${day}T00:00:00Z`);
	const end = start + DAY_MS;
	switch (op) {
		case "<":
			return sql`${column} < ${start}`;
		case "<=":
			return sql`${column} < ${end}`;
		case ">":
			return sql`${column} >= ${end}`;
		case ">=":
			return sql`${column} >= ${start}`;
		default:
			return sql`(${column} >= ${start} AND ${column} < ${end})`;
	}
}

// due: compares the stored YYYY-MM-DD, so an item with no due day never matches.
function onDueDay({ op, day }: DateBound) {
	switch (op) {
		case "<":
			return sql`issue.dueDate < ${day}`;
		case "<=":
			return sql`issue.dueDate <= ${day}`;
		case ">":
			return sql`issue.dueDate > ${day}`;
		case ">=":
			return sql`issue.dueDate >= ${day}`;
		default:
			return sql`issue.dueDate = ${day}`;
	}
}

function onEstimate(bound: EstimateBound) {
	if (bound === "none") return sql`issue.estimate IS NULL`;
	const { op, points } = bound;
	switch (op) {
		case "<":
			return sql`issue.estimate < ${points}`;
		case "<=":
			return sql`issue.estimate <= ${points}`;
		case ">":
			return sql`issue.estimate > ${points}`;
		case ">=":
			return sql`issue.estimate >= ${points}`;
		default:
			return sql`issue.estimate = ${points}`;
	}
}

// A state's group, including a deleted state's, as its deletion log recorded it.
const groupOfState = (stateId: SQL.Query<unknown>) => sql`COALESCE(
	(SELECT "group" FROM state WHERE state.id = ${stateId}),
	(SELECT json_extract(metadata, '$.group') FROM activity_logs
		WHERE entityType = 'state' AND action = 'state.deleted'
			AND entityId = ${stateId})
)`;

// When an item sitting in a completed state now last entered one, read from its
// status logs the way insights does: a move between two completed states
// doesn't count, and an item created completed was completed when created.
const COMPLETED_AT = sql`(CASE WHEN state."group" = 'completed' THEN COALESCE(
	(SELECT MAX(log.createdAt) FROM activity_logs log
		WHERE log.entityType = 'issue' AND log.field = 'status'
			AND log.entityId = issue.id
			AND ${groupOfState(sql`log.newValue`)} = 'completed'
			AND ${groupOfState(sql`log.oldValue`)} IS NOT 'completed'),
	issue.createdAt
) END)`;

// A block holds while both items are open and neither is in the trash.
const openOther = sql`other.deletedAt IS NULL AND other.state IN (
	SELECT id FROM state WHERE "group" NOT IN ('completed', 'cancelled')
)`;
const IS_BLOCKED = sql`(NOT ${FINISHED} AND EXISTS (
	SELECT 1 FROM issue_relation relation
	JOIN issue other ON other.id = relation.sourceId
	WHERE relation.type = 'blocks' AND relation.targetId = issue.id
		AND ${openOther}
))`;
const IS_BLOCKING = sql`(NOT ${FINISHED} AND EXISTS (
	SELECT 1 FROM issue_relation relation
	JOIN issue other ON other.id = relation.targetId
	WHERE relation.type = 'blocks' AND relation.sourceId = issue.id
		AND ${openOther}
))`;

const PRIORITY_ORDER = sql`CASE issue.priority
	WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2
	WHEN 'low' THEN 1 ELSE 0 END`;

// Items with no due day or estimate go last either way. Ties go to the newest change.
function sortOrder({ field, descending }: SearchSort): SQL.Query<unknown> {
	const direction = descending ? sql`DESC` : sql`ASC`;
	switch (field) {
		case "priority":
			return sql`${PRIORITY_ORDER} ${direction}, issue.updatedAt DESC, issue.id`;
		case "due":
			return sql`issue.dueDate IS NULL, issue.dueDate ${direction}, issue.updatedAt DESC, issue.id`;
		case "estimate":
			return sql`issue.estimate IS NULL, issue.estimate ${direction}, issue.updatedAt DESC, issue.id`;
		case "created":
			return sql`issue.createdAt ${direction}, issue.id ${direction}`;
		case "updated":
			return sql`issue.updatedAt ${direction}, issue.id ${direction}`;
		case "rank":
			return sql`issue.rank ${direction}, issue.id ${direction}`;
	}
}

const anyOf = (
	values: string[],
	condition: (value: string) => SQL.Query<unknown>,
) =>
	sql`(${values.map(condition).reduce((all, one) => sql`${all} OR ${one}`)})`;

// A workspace member by display name, full name or email, ignoring case.
const membersNamed = (workspaceSpaceId: string, name: string) => sql`
	SELECT auth_user.id FROM auth_user
	JOIN auth_space_member member
		ON member.userId = auth_user.id AND member.spaceId = ${workspaceSpaceId}
	WHERE lower(auth_user.displayName) = lower(${name})
		OR lower(auth_user.fullName) = lower(${name})
		OR lower(auth_user.email) = lower(${name})`;

type FilterContext = {
	workspaceSpaceId: string;
	// null for a reader outside the workspace, whom "me" never matches.
	userId: string | null;
	today: string;
};

// The conditions a group's own filters add, which all apply. Within the group
// a key's values match either one, except where a key says otherwise, like
// date bounds making a range. A new filter key adds its condition here.
function filterConditions(
	filters: SearchFilters,
	{ workspaceSpaceId, userId, today }: FilterContext,
): SQL.Query<unknown>[] {
	const conditions: SQL.Query<unknown>[] = [];
	if (filters.assignee.length > 0) {
		conditions.push(
			anyOf(filters.assignee, (name) =>
				name.toLowerCase() === "me"
					? sql`issue.assignee = ${userId}`
					: NO_ASSIGNEE.includes(name.toLowerCase())
						? sql`issue.assignee IS NULL`
						: sql`issue.assignee IN (${membersNamed(workspaceSpaceId, name)})`,
			),
		);
	}
	if (filters.label.length > 0) {
		conditions.push(
			anyOf(
				filters.label,
				(name) => sql`EXISTS (
					SELECT 1 FROM issue_label
					JOIN label ON label.id = issue_label.labelId
					WHERE issue_label.issueId = issue.id
						AND lower(label.name) = lower(${name})
				)`,
			),
		);
	}
	if (filters.state.length > 0) {
		conditions.push(
			anyOf(filters.state, (name) => sql`lower(state.name) = lower(${name})`),
		);
	}
	if (filters.type.length > 0) {
		conditions.push(
			anyOf(filters.type, (type) => sql`issue.type = ${type} COLLATE NOCASE`),
		);
	}
	if (filters.priority.length > 0) {
		conditions.push(
			anyOf(filters.priority, (priority) => sql`issue.priority = ${priority}`),
		);
	}
	if (filters.project.length > 0) {
		conditions.push(
			anyOf(
				filters.project,
				(key) => sql`lower(issue.projectId) = lower(${key})`,
			),
		);
	}
	if (filters.cycle.length > 0) {
		conditions.push(
			anyOf(filters.cycle, (name) =>
				name.toLowerCase() === "current"
					? sql`issue.cycleId IN (
						SELECT id FROM cycle WHERE startDate <= ${today} AND endDate >= ${today}
					)`
					: NO_VALUE.includes(name.toLowerCase())
						? sql`issue.cycleId IS NULL`
						: sql`issue.cycleId IN (
							SELECT id FROM cycle WHERE lower(name) = lower(${name})
						)`,
			),
		);
	}
	if (filters.module.length > 0) {
		conditions.push(
			anyOf(filters.module, (name) =>
				NO_VALUE.includes(name.toLowerCase())
					? sql`issue.moduleId IS NULL`
					: sql`issue.moduleId IN (
						SELECT id FROM module WHERE lower(name) = lower(${name})
					)`,
			),
		);
	}
	for (const kind of ["fix", "affects"] as const) {
		const names = kind === "fix" ? filters.release : filters.affects;
		if (names.length === 0) continue;
		conditions.push(
			anyOf(names, (name) =>
				NO_VALUE.includes(name.toLowerCase())
					? sql`NOT EXISTS (
						SELECT 1 FROM issue_release
						WHERE issue_release.issueId = issue.id AND issue_release.kind = ${kind}
					)`
					: sql`EXISTS (
						SELECT 1 FROM issue_release
						JOIN release ON release.id = issue_release.releaseId
						WHERE issue_release.issueId = issue.id
							AND issue_release.kind = ${kind}
							AND lower(release.name) = lower(${name})
					)`,
			),
		);
	}
	for (const bound of filters.created) {
		conditions.push(onDay(sql`issue.createdAt`, bound));
	}
	for (const bound of filters.updated) {
		conditions.push(onDay(sql`issue.updatedAt`, bound));
	}
	for (const bound of filters.due) conditions.push(onDueDay(bound));
	for (const bound of filters.completed) {
		conditions.push(onDay(COMPLETED_AT, bound));
	}
	if (filters.estimate.length > 0) {
		// Like dates, number bounds all apply so two make a range, but
		// estimate:none matches either way, so estimate:none estimate:>5 works.
		const bounds = filters.estimate.filter((bound) => bound !== "none");
		const parts = bounds.map(onEstimate);
		const range = parts.length > 0 ? joined(parts, "AND") : null;
		const none = filters.estimate.includes("none") ? onEstimate("none") : null;
		conditions.push(
			range && none
				? sql`(${none} OR ${range})`
				: ((range ?? none) as SQL.Query<unknown>),
		);
	}
	const people = (name: string) =>
		name.toLowerCase() === "me"
			? sql`${userId}`
			: membersNamed(workspaceSpaceId, name);
	if (filters.reporter.length > 0) {
		conditions.push(
			anyOf(
				filters.reporter,
				(name) => sql`issue.createdBy IN (${people(name)})`,
			),
		);
	}
	if (filters.watcher.length > 0) {
		conditions.push(
			anyOf(
				filters.watcher,
				(name) => sql`EXISTS (
					SELECT 1 FROM issue_watcher
					WHERE issue_watcher.issueId = issue.id
						AND issue_watcher.userId IN (${people(name)})
				)`,
			),
		);
	}
	if (filters.parent.length > 0) {
		conditions.push(
			anyOf(filters.parent, (key) =>
				NO_VALUE.includes(key.toLowerCase())
					? sql`issue.parentId IS NULL`
					: sql`(lower(issue.parentId) = lower(${key})
						OR issue.parentId IN (
							SELECT issueId FROM issue_key_redirect WHERE lower(oldId) = lower(${key})
						))`,
			),
		);
	}
	if (filters.resolution.length > 0) {
		conditions.push(
			anyOf(filters.resolution, (name) =>
				NO_VALUE.includes(name.toLowerCase())
					? sql`issue.resolutionId IS NULL`
					: sql`issue.resolutionId IN (
						SELECT id FROM resolution WHERE lower(name) = lower(${name})
					)`,
			),
		);
	}
	if (filters.is.includes("open")) conditions.push(sql`NOT ${FINISHED}`);
	if (filters.is.includes("overdue")) {
		conditions.push(
			sql`issue.dueDate IS NOT NULL AND issue.dueDate < ${today} AND NOT ${FINISHED}`,
		);
	}
	if (filters.is.includes("blocked")) conditions.push(IS_BLOCKED);
	if (filters.is.includes("blocking")) conditions.push(IS_BLOCKING);
	if (filters.is.includes("awaiting-my-approval")) {
		conditions.push(awaitingApprovalOf(userId));
	}
	if (filters.has.includes("attachment")) {
		conditions.push(
			sql`EXISTS (SELECT 1 FROM attachment WHERE attachment.issueId = issue.id)`,
		);
	}
	if (filters.has.includes("comment")) {
		conditions.push(
			sql`EXISTS (SELECT 1 FROM comment WHERE comment.issueId = issue.id)`,
		);
	}
	if (filters["state-group"].length > 0) {
		conditions.push(
			anyOf(filters["state-group"], (group) => sql`state."group" = ${group}`),
		);
	}
	conditions.push(
		...fieldConditions(filters.field, {
			userId,
			personIds: (name) => membersNamed(workspaceSpaceId, name),
		}),
	);
	return conditions;
}

// A comparison with NULL, like no cycle at all, is NULL, and NOT NULL
// would drop the row; an excluded filter it doesn't match must keep it.
const notMatching = (condition: SQL.Query<unknown>) =>
	sql`NOT COALESCE((${condition}), 0)`;

const joined = (conditions: SQL.Query<unknown>[], operator: "AND" | "OR") =>
	conditions.length === 0
		? sql`1`
		: sql`(${conditions.reduce((all, one) =>
				operator === "AND" ? sql`${all} AND ${one}` : sql`${all} OR ${one}`,
			)})`;

// Filters side by side in one group go through filterConditions together, so
// label:a label:b matches either label, as it did before groups existed.
// Parentheses keep their filters apart: (label:a) label:b needs both.
function treeCondition(
	node: SearchNode,
	context: FilterContext,
): SQL.Query<unknown> {
	switch (node.kind) {
		case "filter":
			return treeCondition({ kind: "and", nodes: [node] }, context);
		case "not":
			return notMatching(treeCondition(node.node, context));
		case "or":
			return joined(
				node.nodes.map((child) => treeCondition(child, context)),
				"OR",
			);
		case "and": {
			const filters = emptyFilters();
			const exclude = emptyFilters();
			const groups: SQL.Query<unknown>[] = [];
			for (const child of node.nodes) {
				if (child.kind === "filter") addFilter(filters, child.filter);
				else if (child.kind === "not" && child.node.kind === "filter")
					addFilter(exclude, child.node.filter);
				else groups.push(treeCondition(child, context));
			}
			return joined(
				[
					...filterConditions(filters, context),
					...filterConditions(exclude, context).map(notMatching),
					...groups,
				],
				"AND",
			);
		}
	}
}

// A name that matches nothing the caller can see is more likely a typo than a
// filter that should find nothing, so it's reported instead.
async function unknownNames(
	filters: SearchFilters,
	workspaceSpaceId: string,
	readable: SQL.Query<unknown>,
): Promise<string[]> {
	const exists = async (query: SQL.Query<unknown>) =>
		((await sql`SELECT EXISTS (${query}) AS found`) as { found: number }[])[0]
			?.found === 1;
	const checks = [
		...filters.assignee
			.filter((name) => !["me", ...NO_ASSIGNEE].includes(name.toLowerCase()))
			.map(async (name) =>
				(await exists(membersNamed(workspaceSpaceId, name)))
					? null
					: `No member of this workspace is named “${name}”.`,
			),
		...filters.label.map(async (name) =>
			(await exists(sql`
				SELECT 1 FROM label JOIN project ON project.id = label.projectId
				WHERE ${readable} AND lower(label.name) = lower(${name})`))
				? null
				: `No project here has a label named “${name}”.`,
		),
		...filters.type.map(async (name) =>
			(await exists(sql`
				SELECT 1 FROM issue_type JOIN project ON project.id = issue_type.projectId
				WHERE ${readable} AND issue_type.name = ${name}`))
				? null
				: `No project here has a work item type named “${name}”.`,
		),
		...filters.state.map(async (name) =>
			(await exists(sql`
				SELECT 1 FROM state JOIN project ON project.id = state.projectId
				WHERE ${readable} AND lower(state.name) = lower(${name})`))
				? null
				: `No project here has a state named “${name}”.`,
		),
		...filters.cycle
			.filter((name) => !["current", ...NO_VALUE].includes(name.toLowerCase()))
			.map(async (name) =>
				(await exists(sql`
					SELECT 1 FROM cycle JOIN project ON project.id = cycle.projectId
					WHERE ${readable} AND lower(cycle.name) = lower(${name})`))
					? null
					: `No project here has a cycle named “${name}”.`,
			),
		...filters.module
			.filter((name) => !NO_VALUE.includes(name.toLowerCase()))
			.map(async (name) =>
				(await exists(sql`
					SELECT 1 FROM module JOIN project ON project.id = module.projectId
					WHERE ${readable} AND lower(module.name) = lower(${name})`))
					? null
					: `No project here has a module named “${name}”.`,
			),
		...[...filters.release, ...filters.affects]
			.filter((name) => !NO_VALUE.includes(name.toLowerCase()))
			.map(async (name) =>
				(await exists(sql`
					SELECT 1 FROM release JOIN project ON project.id = release.projectId
					WHERE ${readable} AND lower(release.name) = lower(${name})`))
					? null
					: `No project here has a release named “${name}”.`,
			),
		...[...filters.reporter, ...filters.watcher]
			.filter((name) => name.toLowerCase() !== "me")
			.map(async (name) =>
				(await exists(membersNamed(workspaceSpaceId, name)))
					? null
					: `No member of this workspace is named “${name}”.`,
			),
		...filters.parent
			.filter((key) => !NO_VALUE.includes(key.toLowerCase()))
			.map(async (key) =>
				(await exists(sql`
					SELECT 1 FROM issue JOIN project ON project.id = issue.projectId
					WHERE ${readable} AND issue.deletedAt IS NULL
						AND (lower(issue.id) = lower(${key})
							OR issue.id IN (
								SELECT issueId FROM issue_key_redirect
								WHERE lower(oldId) = lower(${key})
							))`))
					? null
					: `No work item here has the key “${key}”.`,
			),
		...filters.resolution
			.filter((name) => !NO_VALUE.includes(name.toLowerCase()))
			.map(async (name) =>
				(await exists(sql`
					SELECT 1 FROM resolution JOIN project ON project.id = resolution.projectId
					WHERE ${readable} AND lower(resolution.name) = lower(${name})`))
					? null
					: `No project here has a resolution named “${name}”.`,
			),
		...filters.project.map(async (key) =>
			(await exists(sql`
				SELECT 1 FROM project
				WHERE ${readable} AND lower(project.id) = lower(${key})`))
				? null
				: `No project here has the key “${key}”.`,
		),
		...filters.field.map((match) =>
			fieldMatchError(match, {
				readable,
				personExists: (name) => exists(membersNamed(workspaceSpaceId, name)),
			}),
		),
	];
	return (await Promise.all(checks)).filter(
		(error): error is string => error !== null,
	);
}

// Finds an exact key, a title containing the text, or the text's words anywhere
// in an item's title, description or comments, narrowed by any filters in the
// query (see parseSearchQuery). By default the key comes first, then title
// matches, each ranked by bm25 and then by the newest change. `today` is the
// caller's calendar day, for is:overdue and cycle:current; it defaults to the
// server's UTC day.
export const searchIssues = base
	.input(
		v.object({
			workspaceId: v.string(),
			query: v.pipe(v.string(), v.maxLength(200)),
			projectId: v.optional(v.string()),
			order: v.optional(v.picklist(["updated", "rank"])),
			today: v.optional(Day),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);
		return runIssueSearch(caller.userId, workspace, input);
	});

export type IssueSearchInput = {
	query: string;
	projectId?: string;
	today?: string;
};

/**
 * What a search matches, as SQL for a query over issue joined to project and
 * state, with `join` added: the search's filters and words, and `readable`,
 * the projects the person may read. Throws BAD_REQUEST for a query with
 * mistakes. Null when the query asks for nothing (no filters, under two
 * letters of text), which finds nothing.
 */
export async function prepareIssueSearch(
	userId: string | null,
	workspace: tables["workspace"],
	input: IssueSearchInput,
) {
	const today = input.today ?? new Date().toISOString().slice(0, 10);
	const {
		text: query,
		where,
		filters,
		exclude,
		sort,
		errors,
	} = parseSearchQuery(input.query.trim(), { today });
	const filtered = where !== null || sort !== null;
	if (!filtered && query.length < 2 && errors.length === 0) return null;
	const { readable } = await readableProject(workspace.id, userId);
	if (filtered) {
		for (const set of [filters, exclude]) {
			errors.push(...(await unknownNames(set, workspace.spaceId, readable)));
		}
	}
	if (errors.length > 0) {
		throw new ORPCError("BAD_REQUEST", { message: errors.join(" ") });
	}

	const pattern = `%${escapeLike(query)}%`;
	const match = ftsQuery(query);
	// A moved item's old key finds it too.
	const isKey = sql`(lower(issue.id) = lower(${query})
		OR issue.id IN (
			SELECT issueId FROM issue_key_redirect WHERE lower(oldId) = lower(${query})
		))`;
	const titleLike = sql`issue.title LIKE ${pattern} ESCAPE '!'`;
	// bm25 weighs a word in the title ten times one in a comment. Lower is better.
	const join = match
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
	const conditions = where
		? [
				treeCondition(where, {
					workspaceSpaceId: workspace.spaceId,
					userId,
					today,
				}),
			]
		: [];
	if (query !== "") {
		conditions.push(
			match
				? sql`(${isKey} OR ${titleLike} OR hit.issueId IS NOT NULL)`
				: sql`(${isKey} OR ${titleLike})`,
		);
	}
	if (input.projectId) {
		conditions.push(sql`issue.projectId = ${input.projectId}`);
	}
	const matches =
		conditions.length === 0
			? sql`1`
			: conditions.reduce((all, one) => sql`${all} AND ${one}`);
	return {
		text: query,
		match,
		sort,
		isKey,
		titleLike,
		readable,
		join,
		matches,
		today,
	};
}

/**
 * searchIssues for a person who has already been let into the workspace, so a
 * job with no request, like a saved search's email, searches as them. A null
 * userId searches as a reader from outside, such as a signed-out visitor on a
 * shared dashboard: only the public projects of a public workspace.
 */
export async function runIssueSearch(
	userId: string | null,
	workspace: tables["workspace"],
	input: IssueSearchInput & { order?: "updated" | "rank" },
) {
	const search = await prepareIssueSearch(userId, workspace, input);
	if (!search) return [];
	const { text, match, sort, isKey, titleLike } = search;
	const orderBy = sort
		? sortOrder(sort)
		: input.order === "rank"
			? sql`issue.rank, issue.id`
			: match
				? sql`${isKey} DESC,
					(${titleLike} OR title_hit.issueId IS NOT NULL) DESC,
					hit.score IS NULL, hit.score,
					issue.updatedAt DESC`
				: sql`${isKey} DESC, issue.updatedAt DESC`;
	const issues = await findReadableIssues(
		search.readable,
		search.matches,
		orderBy,
		search.join,
	);
	return searchMatches(issues, text, match);
}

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

		const { readable } = await readableProject(
			input.workspaceId,
			caller.userId,
		);
		const issues = await findReadableIssues(
			readable,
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
				AND issue.deletedAt IS NULL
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
