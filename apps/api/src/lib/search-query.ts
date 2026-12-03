import { DEFAULTS, type IssuePriority, type IssueType } from "@smelp/db";

export const SEARCH_FLAGS = ["open", "overdue"] as const;
type SearchFlag = (typeof SEARCH_FLAGS)[number];

export type SearchFilters = {
	assignee: string[];
	label: string[];
	state: string[];
	type: IssueType[];
	priority: IssuePriority[];
	project: string[];
	is: SearchFlag[];
};

export type ParsedSearch = {
	text: string;
	filters: SearchFilters;
	errors: string[];
};

const KEYS = [
	"assignee",
	"label",
	"state",
	"type",
	"priority",
	"project",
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
	is: "is:overdue",
};

const isKey = (value: string): value is Key => KEYS.includes(value as Key);

const oneOf = <T extends string>(options: readonly T[], value: string) =>
	options.find((option) => option === value.toLowerCase());

// A word runs to the next space outside quotes, so state:"In Progress" is one.
const WORDS = /(?:[^\s"]+|"[^"]*"?)+/g;

/**
 * Splits `key:value` filters out of a search. Words with any other prefix stay
 * in the text. A value may be quoted to hold spaces. The same key twice
 * matches either value, like the board's filters; different keys all apply.
 */
export function parseSearchQuery(query: string): ParsedSearch {
	const filters: SearchFilters = {
		assignee: [],
		label: [],
		state: [],
		type: [],
		priority: [],
		project: [],
		is: [],
	};
	const errors: string[] = [];
	const text: string[] = [];
	let tokens = 0;

	for (const word of query.match(WORDS) ?? []) {
		const colon = word.indexOf(":");
		const key = word.slice(0, colon).toLowerCase();
		if (colon <= 0 || !isKey(key)) {
			text.push(word);
			continue;
		}
		tokens += 1;
		const value = word
			.slice(colon + 1)
			.replace(/^"|"$/g, "")
			.trim();
		if (value === "") {
			errors.push(`Give ${key}: a value, like ${EXAMPLES[key]}.`);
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
				(filters[key] as string[]).push(option);
			} else {
				errors.push(
					`${key}:${value} isn't one of ${options.map((o) => `${key}:${o}`).join(", ")}.`,
				);
			}
			continue;
		}
		filters[key].push(value);
	}

	// Without filters the text stays exactly as typed, spacing included.
	return { text: tokens > 0 ? text.join(" ") : query, filters, errors };
}

export const hasFilters = (filters: SearchFilters) =>
	Object.values(filters).some((values) => values.length > 0);
