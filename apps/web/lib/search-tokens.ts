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
	"created",
	"updated",
	"is",
	"field",
] as const;

export type TokenSuggestion = {
	/** The token as it reads, like "assignee:me". */
	token: string;
	/** The whole search with the last word completed. */
	text: string;
};

type Sources = { members: string[]; projects: string[] };

const quoted = (value: string) => (/\s/.test(value) ? `"${value}"` : value);

const LAST_WORD = /(?:[^\s"]+|"[^"]*"?)+$/;
const MAX_SUGGESTIONS = 6;

/**
 * Completions for the word being typed at the end of a search: a filter's key
 * once two letters of it are typed, or its value after the colon. The word may
 * open a group, like (type:, and OR between filters is never completed. Labels,
 * states, cycle, module, release and custom field names belong to projects, and dates
 * are any day, so they're typed out rather than suggested.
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
		key === "assignee"
			? ["me", "none", ...members]
			: key === "type"
				? ISSUE_TYPES
				: key === "priority"
					? ISSUE_PRIORITIES
					: key === "is"
						? ["open", "overdue"]
						: key === "project"
							? projects
							: key === "cycle"
								? ["current", "none"]
								: key === "module" || key === "release" || key === "affects"
									? ["none"]
									: [];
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
