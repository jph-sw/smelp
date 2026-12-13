import { DB, DEFAULTS } from "@smelp/db";
import type { SQL } from "bun";
import { type IssueSearchInput, prepareIssueSearch } from "../routes/issues";

const sql = new DB().sqlite;

export const GROUP_FIELDS = [
	"state",
	"assignee",
	"priority",
	"type",
	"label",
	"project",
	"cycle",
	"module",
] as const;
export type GroupField = (typeof GROUP_FIELDS)[number];

/** One value of a group-by field, like the state "In Progress". */
export type GroupValue = {
	/** What the rows group on: a lowercased name, an id or an enum value. Null for none. */
	key: string | null;
	label: string;
	/** A state's or label's own colour, else null. */
	color: string | null;
	/**
	 * The search filter that finds this value, like state:"In Progress", or
	 * null when search can't say it, like "no label".
	 */
	filter: string | null;
};

export type IssueCounts = {
	/** Every matching item, once, however many labels it has. */
	total: number;
	groupBy: GroupField[];
	/** One row per combination of values, with its values in groupBy's order. */
	rows: { values: GroupValue[]; count: number }[];
};

// Far more values than a chart or table can show, but a bound all the same.
const MAX_ROWS = 1000;

// Quoted, so a name with spaces stays one value. A name holding a quote can't
// be written as a filter at all.
const quoted = (key: string, value: string) =>
	value.includes('"') ? null : `${key}:"${value}"`;

type Grouping = {
	join: SQL.Query<unknown>;
	key: SQL.Query<unknown>;
	label: SQL.Query<unknown>;
	color: SQL.Query<unknown>;
	value: (key: string | null, label: string | null) => GroupValue;
};

const PRIORITY_RANK = new Map(
	[...DEFAULTS.ISSUE_PRIORITIES].reverse().map((p, i) => [p as string, i]),
);

// Each field's columns come from its own aliases, so two fields can group the
// same query without their joins colliding with each other or the search's.
function grouping(field: GroupField, n: number): Grouping {
	const a = (name: string) => sql(`g${n}_${name}`);
	const none = sql`NULL`;
	switch (field) {
		case "state":
			// States are per project. Grouping by name puts every project's
			// "In Progress" together, as state:"In Progress" finds them.
			return {
				join: sql``,
				key: sql`lower(state.name)`,
				label: sql`MIN(state.name)`,
				color: sql`MIN(state.color)`,
				value: (key, label) => ({
					key,
					label: label ?? "",
					color: null,
					filter: quoted("state", label ?? ""),
				}),
			};
		case "assignee":
			return {
				join: sql`LEFT JOIN auth_user ${a("user")} ON ${a("user")}.id = issue.assignee`,
				key: sql`issue.assignee`,
				label: sql`MIN(${a("user")}.displayName)`,
				color: none,
				value: (key, label) =>
					key === null
						? {
								key,
								label: "Unassigned",
								color: null,
								filter: "assignee:none",
							}
						: {
								key,
								label: label ?? "",
								color: null,
								filter: quoted("assignee", label ?? ""),
							},
			};
		case "priority":
		case "type":
			return {
				join: sql``,
				key: field === "priority" ? sql`issue.priority` : sql`issue.type`,
				label: none,
				color: none,
				value: (key) => ({
					key,
					label: key ?? "",
					color: null,
					filter:
						field === "type" ? quoted("type", key ?? "") : `${field}:${key}`,
				}),
			};
		case "project":
			return {
				join: sql``,
				key: sql`issue.projectId`,
				label: sql`MIN(project.name)`,
				color: none,
				value: (key, label) => ({
					key,
					label: label ?? key ?? "",
					color: null,
					filter: `project:${key}`,
				}),
			};
		case "label":
			// An item with two labels counts under each.
			return {
				join: sql`LEFT JOIN issue_label ${a("il")} ON ${a("il")}.issueId = issue.id
					LEFT JOIN label ${a("label")} ON ${a("label")}.id = ${a("il")}.labelId`,
				key: sql`lower(${a("label")}.name)`,
				label: sql`MIN(${a("label")}.name)`,
				color: sql`MIN(${a("label")}.color)`,
				value: (key, label) =>
					key === null
						? { key, label: "No label", color: null, filter: null }
						: {
								key,
								label: label ?? "",
								color: null,
								filter: quoted("label", label ?? ""),
							},
			};
		case "cycle":
		case "module": {
			const table = sql(field);
			const column =
				field === "cycle" ? sql`issue.cycleId` : sql`issue.moduleId`;
			return {
				join: sql`LEFT JOIN ${table} ${a(field)} ON ${a(field)}.id = ${column}`,
				key: sql`lower(${a(field)}.name)`,
				label: sql`MIN(${a(field)}.name)`,
				color: none,
				value: (key, label) =>
					key === null
						? {
								key,
								label: field === "cycle" ? "No cycle" : "No module",
								color: null,
								filter: `${field}:none`,
							}
						: {
								key,
								label: label ?? "",
								color: null,
								filter: quoted(field, label ?? ""),
							},
			};
		}
	}
}

type Row = Record<string, string | number | null>;

/**
 * Counts every work item a search finds that the person can read, grouped by
 * up to two fields. It shares the search's parser and conditions, so a count
 * always agrees with what the search page lists, without its 50-item limit.
 * An unknown name in the query throws BAD_REQUEST, as the search does.
 */
export async function countIssues(
	userId: string | null,
	workspace: Parameters<typeof prepareIssueSearch>[1],
	input: IssueSearchInput & {
		groupBy?: GroupField[];
		/** Only items created on or after this UTC day, YYYY-MM-DD. */
		createdSince?: string;
	},
): Promise<IssueCounts> {
	const groupBy = input.groupBy ?? [];
	const search = await prepareIssueSearch(userId, workspace, input);
	if (!search) return { total: 0, groupBy, rows: [] };
	const created = input.createdSince
		? sql`issue.createdAt >= ${Date.parse(`${input.createdSince}T00:00:00Z`)}`
		: sql`1`;
	const from = (join: SQL.Query<unknown>) => sql`
		FROM issue
		JOIN project ON project.id = issue.projectId
		JOIN state ON state.id = issue.state
		${search.join}
		${join}
		WHERE ${search.readable}
			AND issue.deletedAt IS NULL
			AND ${search.matches}
			AND ${created}`;

	const [totalRow] = (await sql`
		SELECT COUNT(DISTINCT issue.id) AS total ${from(sql``)}
	`) as { total: number }[];
	const total = totalRow?.total ?? 0;
	if (groupBy.length === 0 || total === 0) return { total, groupBy, rows: [] };

	const groups = groupBy.map((field, n) => grouping(field, n));
	const select = groups.map(
		(g, n) =>
			sql`${g.key} AS ${sql(`k${n}`)}, ${g.label} AS ${sql(`l${n}`)}, ${g.color} AS ${sql(`c${n}`)}`,
	);
	const columns = select.reduce((all, one) => sql`${all}, ${one}`);
	const joins = groups
		.map((g) => g.join)
		.reduce((all, one) => sql`${all} ${one}`);
	const keys = groups
		.map((_, n) => sql(`k${n}`))
		.reduce((all, one) => sql`${all}, ${one}`);
	const found = (await sql`
		SELECT ${columns}, COUNT(DISTINCT issue.id) AS count
		${from(joins)}
		GROUP BY ${keys}
		ORDER BY count DESC
		LIMIT ${MAX_ROWS}
	`) as Row[];

	const rows = found.map((row) => ({
		count: Number(row.count),
		values: groups.map((g, n) => {
			const key = row[`k${n}`] as string | null;
			const value = g.value(key, row[`l${n}`] as string | null);
			const color = row[`c${n}`] as string | null;
			return color ? { ...value, color } : value;
		}),
	}));
	// Most first, then by name. Priority keeps its own order, urgent first.
	const rank = (field: GroupField, value: GroupValue) =>
		field === "priority" ? (PRIORITY_RANK.get(value.key ?? "") ?? 99) : 0;
	rows.sort((x, y) => {
		for (const [n, field] of groupBy.entries()) {
			const a = x.values[n] as GroupValue;
			const b = y.values[n] as GroupValue;
			const byRank = rank(field, a) - rank(field, b);
			if (byRank !== 0) return byRank;
		}
		return (
			y.count - x.count ||
			x.values
				.map((v) => v.label)
				.join("\u0000")
				.localeCompare(y.values.map((v) => v.label).join("\u0000"))
		);
	});
	return { total, groupBy, rows };
}
