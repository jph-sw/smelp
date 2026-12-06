import type { CustomFieldValue, tables } from "@smelp/db";
import { type GroupBy, isGroupBy } from "./board-grouping";
import { isDueThisWeek, isOverdue } from "./due-date";
import { isListSort, type ListSort } from "./issue-list-sort";
import { type IssuePriority, isIssuePriority } from "./issue-priorities";
import { type IssueType, isIssueType } from "./issue-types";

export type BoardFilters = {
	q?: string;
	assignee?: string[];
	label?: string[];
	state?: string;
	type?: IssueType;
	priority?: IssuePriority;
	cycle?: string;
	module?: string;
	/** Fix release ids an item may have, or NO_RELEASE for items with none. */
	release?: string[];
	due?: DueFilter;
	/**
	 * Custom field filters by field id: the option ids or user ids an item's
	 * value may hold, NO_FIELD_VALUE for none, or CHECKED or UNCHECKED.
	 */
	fields?: Record<string, string[]>;
};

export const DUE_FILTERS = ["overdue", "week"] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];

const isDueFilter = (value: unknown): value is DueFilter =>
	DUE_FILTERS.includes(value as DueFilter);

export const UNASSIGNED = "unassigned";
export const NO_CYCLE = "none";
export const CURRENT_CYCLE = "current";
// Written only when a board opens on the current cycle by default, where no
// cycle filter would otherwise mean the current cycle.
export const ALL_CYCLES = "all";
export const NO_MODULE = "none";
export const NO_RELEASE = "none";
export const NO_FIELD_VALUE = "none";
export const CHECKED = "checked";
export const UNCHECKED = "unchecked";

/**
 * The filters a board applies. When the project opens on its current cycle, a
 * board with no cycle chosen shows that cycle, or every item while no cycle is
 * running.
 */
export function effectiveBoardFilters(
	filters: BoardFilters,
	opensOnCurrentCycle: boolean,
	hasCurrentCycle: boolean,
): BoardFilters {
	return opensOnCurrentCycle && hasCurrentCycle && !filters.cycle
		? { ...filters, cycle: CURRENT_CYCLE }
		: filters;
}

type FilterableIssue = Pick<
	tables["issue"],
	| "id"
	| "title"
	| "assignee"
	| "state"
	| "type"
	| "priority"
	| "cycleId"
	| "moduleId"
	| "dueDate"
> & {
	labelIds: string[];
	customFields?: Record<string, CustomFieldValue>;
	fixReleaseIds?: string[];
};

type FilterContext = {
	today: string;
	states: Pick<tables["state"], "id" | "group">[];
	currentCycleId: string | null;
};

const asString = (value: unknown) =>
	typeof value === "string" || typeof value === "number"
		? String(value)
		: undefined;

// Accepts the single id that older links carried as well as a list.
function asIdList(value: unknown) {
	const ids = (Array.isArray(value) ? value : [value])
		.map(asString)
		.filter((id): id is string => Boolean(id));
	return ids.length > 0 ? [...new Set(ids)] : undefined;
}

function asFieldFilters(value: unknown) {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return undefined;
	}
	const entries = Object.entries(value).flatMap(([fieldId, wanted]) => {
		const ids = asIdList(wanted);
		return fieldId && ids ? [[fieldId, ids] as const] : [];
	});
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Leaves out filters on fields the project no longer has. */
export function withKnownFields(
	filters: BoardFilters,
	fieldIds: readonly string[],
): BoardFilters {
	if (!filters.fields) return filters;
	const fields = Object.fromEntries(
		Object.entries(filters.fields).filter(([id]) => fieldIds.includes(id)),
	);
	return {
		...filters,
		fields: Object.keys(fields).length > 0 ? fields : undefined,
	};
}

function matchesFieldValue(
	wanted: string,
	value: CustomFieldValue | undefined,
) {
	if (wanted === NO_FIELD_VALUE) return value === undefined;
	if (wanted === CHECKED) return value === true;
	// An item that never set the box hasn't checked it either.
	if (wanted === UNCHECKED) return value !== true;
	return Array.isArray(value) ? value.includes(wanted) : value === wanted;
}

export function parseBoardFilters(
	search: Record<string, unknown>,
): BoardFilters {
	return {
		q: asString(search.q),
		assignee: asIdList(search.assignee),
		label: asIdList(search.label),
		state: asString(search.state),
		type: isIssueType(search.type) ? search.type : undefined,
		priority: isIssuePriority(search.priority) ? search.priority : undefined,
		module: asString(search.module),
		cycle: asString(search.cycle),
		release: asIdList(search.release),
		due: isDueFilter(search.due) ? search.due : undefined,
		fields: asFieldFilters(search.fields),
	};
}

// Without "view", the page shows the board, so existing links keep working.
export type BoardSearch = BoardFilters & {
	view?: "list" | "calendar";
	sort?: ListSort;
	group?: GroupBy;
	/** The custom fields the list shows a column for, by id, in order. */
	columns?: string[];
};

export const parseBoardSearch = (
	search: Record<string, unknown>,
): BoardSearch => ({
	...parseBoardFilters(search),
	view:
		search.view === "list" || search.view === "calendar"
			? search.view
			: undefined,
	sort: isListSort(search.sort) ? search.sort : undefined,
	group: isGroupBy(search.group) ? search.group : undefined,
	columns: asIdList(search.columns),
});

const boardSearchKey = (projectId: string) => `smelp.board-search.${projectId}`;

export function rememberBoardSearch(projectId: string, search: BoardSearch) {
	try {
		sessionStorage.setItem(boardSearchKey(projectId), JSON.stringify(search));
	} catch {}
}

/** The view of this project's board last open in this tab. */
export function recallBoardSearch(projectId: string): BoardSearch {
	try {
		const stored = sessionStorage.getItem(boardSearchKey(projectId));
		return stored ? parseBoardSearch(JSON.parse(stored)) : {};
	} catch {
		return {};
	}
}

const matchesRef = (
	wanted: string | undefined,
	none: string,
	actual: string | null,
) => !wanted || (wanted === none ? !actual : actual === wanted);

export function matchesFilters(
	issue: FilterableIssue,
	filters: BoardFilters,
	{ today, states, currentCycleId }: FilterContext,
) {
	if (filters.q) {
		const query = filters.q.toLowerCase();
		const matches =
			issue.title.toLowerCase().includes(query) ||
			issue.id.toLowerCase().includes(query);
		if (!matches) return false;
	}
	if (
		filters.assignee &&
		!filters.assignee.some((assignee) =>
			matchesRef(assignee, UNASSIGNED, issue.assignee),
		)
	) {
		return false;
	}
	if (
		filters.label &&
		!filters.label.some((label) => issue.labelIds.includes(label))
	) {
		return false;
	}
	if (filters.release) {
		const ids = issue.fixReleaseIds ?? [];
		const matches = filters.release.some((release) =>
			release === NO_RELEASE ? ids.length === 0 : ids.includes(release),
		);
		if (!matches) return false;
	}
	for (const [fieldId, wanted] of Object.entries(filters.fields ?? {})) {
		const value = issue.customFields?.[fieldId];
		if (!wanted.some((each) => matchesFieldValue(each, value))) return false;
	}
	if (filters.due) {
		const group = states.find((state) => state.id === issue.state)?.group;
		const isDue = filters.due === "overdue" ? isOverdue : isDueThisWeek;
		if (!isDue(issue.dueDate, group, today)) return false;
	}
	return (
		(!filters.state || issue.state === filters.state) &&
		(!filters.type || issue.type === filters.type) &&
		(!filters.priority || issue.priority === filters.priority) &&
		(filters.cycle === CURRENT_CYCLE
			? currentCycleId !== null && issue.cycleId === currentCycleId
			: filters.cycle === ALL_CYCLES ||
				matchesRef(filters.cycle, NO_CYCLE, issue.cycleId)) &&
		matchesRef(filters.module, NO_MODULE, issue.moduleId)
	);
}

export function isFiltered(filters: BoardFilters) {
	return Boolean(
		filters.q ||
			filters.assignee ||
			filters.label ||
			filters.state ||
			filters.type ||
			filters.priority ||
			(filters.cycle && filters.cycle !== ALL_CYCLES) ||
			filters.module ||
			filters.release ||
			filters.due ||
			filters.fields,
	);
}
