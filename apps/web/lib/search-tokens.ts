import { ISSUE_PRIORITIES } from "./issue-priorities";
import { ISSUE_TYPES } from "./issue-types";

// The filters issues.search understands. Keep in sync with
// apps/api/src/lib/search-query.ts.
export const SEARCH_KEYS = [
	"assignee",
	"label",
	"state",
	"type",
	"priority",
	"project",
	"cycle",
	"module",
	"release",
	"affects",
	"reporter",
	"watcher",
	"parent",
	"resolution",
	"created",
	"updated",
	"due",
	"completed",
	"estimate",
	"is",
	"has",
	"state-group",
	"field",
	"sort",
] as const;

export type TokenSuggestion = {
	/** The token as it reads, like "assignee:me". */
	token: string;
	/** The whole search with the last word completed. */
	text: string;
};

type Sources = { members: string[]; projects: string[] };

const SORT_FIELDS = [
	"priority",
	"due",
	"created",
	"updated",
	"estimate",
	"rank",
];

const VALUES: Record<string, (sources: Sources) => readonly string[]> = {
	assignee: ({ members }) => ["me", "none", ...members],
	reporter: ({ members }) => ["me", ...members],
	watcher: ({ members }) => ["me", ...members],
	type: () => ISSUE_TYPES,
	priority: () => ISSUE_PRIORITIES,
	is: () => ["open", "overdue", "blocked", "blocking", "awaiting-my-approval"],
	has: () => ["attachment", "comment"],
	"state-group": () => [
		"backlog",
		"unstarted",
		"started",
		"completed",
		"cancelled",
	],
	project: ({ projects }) => projects,
	cycle: () => ["current", "none"],
	module: () => ["none"],
	release: () => ["none"],
	affects: () => ["none"],
	parent: () => ["none"],
	resolution: () => [
		"Done",
		"Won't do",
		"Duplicate",
		"Cannot reproduce",
		"none",
	],
	estimate: () => ["none"],
	created: () => ["today"],
	updated: () => ["today"],
	due: () => ["today"],
	completed: () => ["today"],
	sort: () => SORT_FIELDS.flatMap((field) => [field, `-${field}`]),
};

const quoted = (value: string) => (/\s/.test(value) ? `"${value}"` : value);

const LAST_WORD = /(?:[^\s"]+|"[^"]*"?)+$/;
const MAX_SUGGESTIONS = 6;

/**
 * Completions for the word being typed at the end of a search: a filter's key
 * once two letters of it are typed, or its value after the colon. The word may
 * open a group, like (type:, and OR between filters is never completed. Labels,
 * states, cycle, module, release and custom field names and parent keys belong to
 * projects, and dates and estimates are any value, so they're typed out rather
 * than suggested, apart from today.
 */
export function searchTokenSuggestions(
	text: string,
	{ members, projects }: Sources,
): TokenSuggestion[] {
	const typedWord = text.match(LAST_WORD)?.[0];
	if (!typedWord) return [];
	// Opening parentheses and a leading minus, like (-label:bug or -(label:,
	// stay put in front of the completed word.
	const prefix = typedWord.match(/^(?:-?\()*-?/)?.[0] ?? "";
	const word = typedWord.slice(prefix.length);
	const before = text.slice(0, text.length - typedWord.length);
	const colon = word.indexOf(":");

	if (colon === -1) {
		if (word.length < 2) return [];
		return SEARCH_KEYS.filter(
			(key) => key.startsWith(word.toLowerCase()) && key !== word,
		).map((key) => ({
			token: `${prefix}${key}:`,
			text: `${before}${prefix}${key}:`,
		}));
	}

	const key = word.slice(0, colon).toLowerCase();
	const typed = word
		.slice(colon + 1)
		.replace(/^"/, "")
		.toLowerCase();
	const values: readonly string[] =
		(Object.hasOwn(VALUES, key) && VALUES[key]?.({ members, projects })) || [];
	return [...new Set(values)]
		.filter((value) => {
			const lower = value.toLowerCase();
			return lower.startsWith(typed) && lower !== typed;
		})
		.slice(0, MAX_SUGGESTIONS)
		.map((value) => {
			const token = `${prefix}${key}:${quoted(value)}`;
			return { token, text: `${before}${token} ` };
		});
}

export type SearchToken = {
	text: string;
	/** A filter the search knows, one it doesn't, OR, or words to look for. */
	kind: "filter" | "unknown" | "operator" | "text";
};

const WORD = /(?:[^\s"]+|"[^"]*"?)+/g;

/** Splits a search into its words, marking which are filters, for highlighting. */
export function searchTokens(text: string): SearchToken[] {
	return [...text.matchAll(WORD)].map(([word]) => {
		if (word === "OR") return { text: word, kind: "operator" };
		const bare = word.replace(/^(?:-?\()*-?/, "");
		const colon = bare.indexOf(":");
		if (colon <= 0) return { text: word, kind: "text" };
		const key = bare.slice(0, colon).toLowerCase();
		const known = (SEARCH_KEYS as readonly string[]).includes(key);
		return { text: word, kind: known ? "filter" : "unknown" };
	});
}
