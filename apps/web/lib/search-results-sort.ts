// How the workspace search results page orders its list. Without a sort the
// results keep the server's order, best match first.
export const SEARCH_SORT_COLUMNS = [
	"key",
	"title",
	"project",
	"state",
	"assignee",
	"updated",
] as const;
export type SearchSortColumn = (typeof SEARCH_SORT_COLUMNS)[number];
// "-" means descending.
export type SearchSort = SearchSortColumn | `-${SearchSortColumn}`;

type SortableResult = {
	id: string;
	title: string;
	projectName: string;
	stateName: string;
	stateGroup: string;
	assigneeName: string | null;
	updatedAt: number;
};

const STATE_GROUPS = [
	"backlog",
	"unstarted",
	"started",
	"completed",
	"cancelled",
];

const textOrder = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

const VALUES: Record<
	SearchSortColumn,
	(result: SortableResult) => string | number | null
> = {
	key: (result) => result.id,
	title: (result) => result.title,
	project: (result) => result.projectName,
	state: (result) => result.stateName,
	assignee: (result) => result.assigneeName,
	updated: (result) => result.updatedAt,
};

// Newest first is the useful way to start on a date.
const DESCENDING_FIRST: ReadonlySet<SearchSortColumn> = new Set(["updated"]);

export function parseSearchSort(value: unknown): SearchSort | undefined {
	if (typeof value !== "string") return undefined;
	const column = value.startsWith("-") ? value.slice(1) : value;
	return (SEARCH_SORT_COLUMNS as readonly string[]).includes(column)
		? (value as SearchSort)
		: undefined;
}

export function searchSortAria(
	sort: SearchSort | undefined,
	column: SearchSortColumn,
): "ascending" | "descending" | "none" {
	if (sort === column) return "ascending";
	if (sort === `-${column}`) return "descending";
	return "none";
}

/** First click, second click, then back to best match first. */
export function nextSearchSort(
	current: SearchSort | undefined,
	column: SearchSortColumn,
): SearchSort | undefined {
	const ascending: SearchSort = column;
	const descending: SearchSort = `-${column}`;
	const [first, second] = DESCENDING_FIRST.has(column)
		? [descending, ascending]
		: [ascending, descending];
	if (current === first) return second;
	if (current === second) return undefined;
	return first;
}

// Missing values stay last whichever way the column runs, and ties keep the
// server's order.
export function sortSearchResults<Result extends SortableResult>(
	results: readonly Result[],
	sort: SearchSort | undefined,
): Result[] {
	if (!sort) return [...results];
	const descending = sort.startsWith("-");
	const column = (descending ? sort.slice(1) : sort) as SearchSortColumn;
	const value = VALUES[column];
	const stateGroup = (result: Result) =>
		STATE_GROUPS.indexOf(result.stateGroup);
	return results
		.map((result, index) => ({ result, index }))
		.sort((a, b) => {
			let order = 0;
			if (column === "state")
				order = stateGroup(a.result) - stateGroup(b.result);
			if (order === 0) {
				const x = value(a.result);
				const y = value(b.result);
				if (x === null || y === null) {
					if (x !== y) return x === null ? 1 : -1;
				} else {
					order =
						typeof x === "number" && typeof y === "number"
							? x - y
							: textOrder.compare(String(x), String(y));
				}
			}
			if (order !== 0) return descending ? -order : order;
			return a.index - b.index;
		})
		.map(({ result }) => result);
}
