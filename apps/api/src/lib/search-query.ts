import { DEFAULTS, type IssuePriority, type IssueType } from "@smelp/db";

export const SEARCH_FLAGS = ["open", "overdue"] as const;
type SearchFlag = (typeof SEARCH_FLAGS)[number];

/** A bound on a whole UTC day, like created:>=2026-11-01. */
export type DateBound = { op: "<" | "<=" | "=" | ">=" | ">"; day: string };

export type SearchFilters = {
	assignee: string[];
	label: string[];
	state: string[];
	type: IssueType[];
	priority: IssuePriority[];
	project: string[];
	cycle: string[];
	module: string[];
	created: DateBound[];
	updated: DateBound[];
	is: SearchFlag[];
};

export type ParsedSearch = {
	text: string;
	filters: SearchFilters;
	/** Filters written with a leading minus, like -label:bug. */
	exclude: SearchFilters;
	errors: string[];
};

const KEYS = [
	"assignee",
	"label",
	"state",
	"type",
	"priority",
	"project",
	"cycle",
	"module",
	"created",
	"updated",
	"is",
] as const;
type Key = (typeof KEYS)[number];

const EXAMPLES: Record<Key, string> = {
	assignee: "assignee:me",
	label: "label:bug",
	state: 'state:"In Progress"',
	type: "type:bug",
	priority: "priority:high",
	project: "project:WEB",
	cycle: "cycle:current",
	module: "module:Billing",
	created: "created:>=2026-11-01",
	updated: "updated:<2026-11-01",
	is: "is:overdue",
};

const isKey = (value: string): value is Key => KEYS.includes(value as Key);

const oneOf = <T extends string>(options: readonly T[], value: string) =>
	options.find((option) => option === value.toLowerCase());

const emptyFilters = (): SearchFilters => ({
	assignee: [],
	label: [],
	state: [],
	type: [],
	priority: [],
	project: [],
	cycle: [],
	module: [],
	created: [],
	updated: [],
	is: [],
});

// A word runs to the next space outside quotes, so state:"In Progress" is one.
const WORDS = /(?:[^\s"]+|"[^"]*"?)+/g;
const DATE_BOUND = /^(<=|>=|<|>|=)?(\d{4}-\d{2}-\d{2})$/;

function dateBound(value: string): DateBound | null {
	const found = value.match(DATE_BOUND);
	const day = found?.[2];
	if (!day) return null;
	// Date.parse rolls 2026-02-30 over to March, so the day must read back.
	const time = Date.parse(`${day}T00:00:00Z`);
	if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== day)
		return null;
	return { op: (found[1] ?? "=") as DateBound["op"], day };
}

/**
 * Splits `key:value` filters out of a search. Words with any other prefix stay
 * in the text. A value may be quoted to hold spaces. The same key twice
 * matches either value, like the board's filters, except dates, whose bounds
 * all apply so they can make a range; different keys all apply. A minus right
 * before a key, like -label:bug, leaves out what the filter matches. A minus
 * before anything else, like -bug, stays text.
 */
export function parseSearchQuery(query: string): ParsedSearch {
	const filters = emptyFilters();
	const exclude = emptyFilters();
	const errors: string[] = [];
	const text: string[] = [];
	let tokens = 0;

	for (const word of query.match(WORDS) ?? []) {
		const negated = word.startsWith("-");
		const token = negated ? word.slice(1) : word;
		const colon = token.indexOf(":");
		const key = token.slice(0, colon).toLowerCase();
		if (colon <= 0 || !isKey(key)) {
			text.push(word);
			continue;
		}
		tokens += 1;
		const into = negated ? exclude : filters;
		const value = token
			.slice(colon + 1)
			.replace(/^"|"$/g, "")
			.trim();
		if (value === "") {
			errors.push(`Give ${key}: a value, like ${EXAMPLES[key]}.`);
			continue;
		}
		if (key === "created" || key === "updated") {
			const bound = dateBound(value);
			if (bound) {
				into[key].push(bound);
			} else {
				errors.push(
					`${key}:${value} isn't a day. Write it as YYYY-MM-DD, optionally after <, <=, > or >=, like ${EXAMPLES[key]}.`,
				);
			}
			continue;
		}
		if (key === "type" || key === "priority" || key === "is") {
			const options =
				key === "type"
					? DEFAULTS.ISSUE_TYPES
					: key === "priority"
						? DEFAULTS.ISSUE_PRIORITIES
						: SEARCH_FLAGS;
			const option = oneOf(options, value);
			if (option) {
				(into[key] as string[]).push(option);
			} else {
				errors.push(
					`${key}:${value} isn't one of ${options.map((o) => `${key}:${o}`).join(", ")}.`,
				);
			}
			continue;
		}
		into[key].push(value);
	}

	// Without filters the text stays exactly as typed, spacing included.
	return {
		text: tokens > 0 ? text.join(" ") : query,
		filters,
		exclude,
		errors,
	};
}

export const hasFilters = (filters: SearchFilters) =>
	Object.values(filters).some((values) => values.length > 0);
