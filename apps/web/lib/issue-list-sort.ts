import type { CustomFieldValue, ProjectMember, tables } from "@smelp/db";
import { ISSUE_PRIORITIES } from "./issue-priorities";
import { byRank } from "./rank";

export const LIST_SORT_COLUMNS = [
	"key",
	"title",
	"state",
	"assignee",
	"priority",
	"due",
] as const;
export type ListSortColumn = (typeof LIST_SORT_COLUMNS)[number];

/** A custom field's column, by the field's id. */
export type FieldSortColumn = `field:${string}`;
export type SortColumn = ListSortColumn | FieldSortColumn;

// One value, so a direction can't exist without a column. "-" means descending.
export type ListSort = SortColumn | `-${SortColumn}`;

const FIELD_PREFIX = "field:";
export const fieldSortColumn = (fieldId: string): FieldSortColumn =>
	`${FIELD_PREFIX}${fieldId}`;
/** The custom field a column shows, or null for a built-in column. */
export const sortedFieldId = (column: SortColumn) =>
	column.startsWith(FIELD_PREFIX) ? column.slice(FIELD_PREFIX.length) : null;

type SortableIssue = Pick<
	tables["issue"],
	"id" | "title" | "state" | "assignee" | "priority" | "dueDate" | "rank"
> & { customFields?: Record<string, CustomFieldValue> };

type SortField = {
	id: string;
	type: string;
	options: { id: string }[];
};

type SortContext = {
	states: Pick<tables["state"], "id">[];
	members: Pick<ProjectMember, "userId" | "displayName">[];
	fields?: SortField[];
};

type SortLookups = {
	stateOrder: Map<string, number>;
	memberNames: Map<string, string>;
	fieldById: Map<string, SortField>;
};

type SortValue = string | number | null;

const WELL_FORMED_DAY = /^\d{4}-\d{2}-\d{2}$/;

const SORT_VALUES: Record<
	ListSortColumn,
	(issue: SortableIssue, lookups: SortLookups) => SortValue
> = {
	key: (issue) => issue.id,
	title: (issue) => issue.title,
	state: (issue, { stateOrder }) => stateOrder.get(issue.state) ?? null,
	assignee: (issue, { memberNames }) =>
		(issue.assignee && memberNames.get(issue.assignee)) || null,
	priority: (issue) => ISSUE_PRIORITIES.indexOf(issue.priority),
	due: ({ dueDate }) => (dueDate ? dayNumber(dueDate) : null),
};

const dayNumber = (day: string) =>
	WELL_FORMED_DAY.test(day) ? Number(day.replaceAll("-", "")) : null;

// Options sort in the field's order, a multi select by its first option, people
// by name and a checked box after an unchecked one.
function fieldSortValue(
	issue: SortableIssue,
	fieldId: string,
	{ fieldById, memberNames }: SortLookups,
): SortValue {
	const field = fieldById.get(fieldId);
	const value = issue.customFields?.[fieldId];
	if (!field || value === undefined) return null;
	const optionIndex = (id: string | undefined) => {
		const index = field.options.findIndex((option) => option.id === id);
		return index === -1 ? null : index;
	};
	switch (field.type) {
		case "number":
			return typeof value === "number" ? value : null;
		case "date":
			return typeof value === "string" ? dayNumber(value) : null;
		case "checkbox":
			return value === true ? 1 : 0;
		case "select":
			return typeof value === "string" ? optionIndex(value) : null;
		case "multi_select":
			return Array.isArray(value) ? optionIndex(value[0]) : null;
		case "person":
			return typeof value === "string"
				? (memberNames.get(value) ?? null)
				: null;
		default:
			return typeof value === "string" ? value : null;
	}
}

const sortValue = (
	issue: SortableIssue,
	column: SortColumn,
	lookups: SortLookups,
) => {
	const fieldId = sortedFieldId(column);
	return fieldId === null
		? SORT_VALUES[column as ListSortColumn](issue, lookups)
		: fieldSortValue(issue, fieldId, lookups);
};

const DESCENDING_FIRST: ReadonlySet<ListSortColumn> = new Set(["priority"]);

const textOrder = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

export function parseListSort(sort: ListSort) {
	const descending = sort.startsWith("-");
	return {
		column: (descending ? sort.slice(1) : sort) as SortColumn,
		descending,
	};
}

export function isListSort(value: unknown): value is ListSort {
	if (typeof value !== "string") return false;
	const { column } = parseListSort(value as ListSort);
	return (
		LIST_SORT_COLUMNS.includes(column as ListSortColumn) ||
		(column.startsWith(FIELD_PREFIX) && column.length > FIELD_PREFIX.length)
	);
}

export function nextListSort(
	current: ListSort | undefined,
	column: SortColumn,
): ListSort | undefined {
	const ascending: ListSort = column;
	const descending: ListSort = `-${column}`;
	const [first, second] = DESCENDING_FIRST.has(column as ListSortColumn)
		? [descending, ascending]
		: [ascending, descending];
	if (current === first) return second;
	if (current === second) return undefined;
	return first;
}

export function reverseListSort(sort: ListSort): ListSort {
	const { column, descending } = parseListSort(sort);
	return descending ? column : `-${column}`;
}

export function listSortAria(
	sort: ListSort | undefined,
	column: SortColumn,
): "ascending" | "descending" | "none" {
	if (!sort) return "none";
	const active = parseListSort(sort);
	if (active.column !== column) return "none";
	return active.descending ? "descending" : "ascending";
}

// Missing values stay last whichever way the column runs.
function compareValues(a: SortValue, b: SortValue, descending: boolean) {
	if (a === null || b === null) {
		if (a === b) return 0;
		return a === null ? 1 : -1;
	}
	const order =
		typeof a === "number" && typeof b === "number"
			? a - b
			: textOrder.compare(String(a), String(b));
	return descending ? -order : order;
}

// Without a sort, items run in the project's backlog order, across states. A
// column's ties keep the board's order whichever way the column runs.
export function sortIssues<Issue extends SortableIssue>(
	issues: readonly Issue[],
	sort: ListSort | undefined,
	{ states, members, fields = [] }: SortContext,
): Issue[] {
	const lookups: SortLookups = {
		stateOrder: new Map(states.map((state, index) => [state.id, index])),
		memberNames: new Map(
			members.map((member) => [member.userId, member.displayName]),
		),
		fieldById: new Map(fields.map((field) => [field.id, field])),
	};
	const active = sort ? parseListSort(sort) : undefined;
	const stateIndex = (issue: Issue) => lookups.stateOrder.get(issue.state) ?? 0;

	return issues
		.filter((issue) => lookups.stateOrder.has(issue.state))
		.map((issue) => ({
			issue,
			value: active ? sortValue(issue, active.column, lookups) : null,
		}))
		.sort(
			(a, b) =>
				(active
					? compareValues(a.value, b.value, active.descending) ||
						stateIndex(a.issue) - stateIndex(b.issue)
					: 0) || byRank(a.issue, b.issue),
		)
		.map(({ issue }) => issue);
}
