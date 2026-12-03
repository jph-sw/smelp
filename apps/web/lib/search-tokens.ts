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
	"is",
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
 * once two letters of it are typed, or its value after the colon. Labels and
 * states belong to projects, so they're typed out rather than suggested.
 */
export function searchTokenSuggestions(
	text: string,
	{ members, projects }: Sources,
): TokenSuggestion[] {
	const word = text.match(LAST_WORD)?.[0];
	if (!word) return [];
	const before = text.slice(0, text.length - word.length);
	const colon = word.indexOf(":");

	if (colon === -1) {
		if (word.length < 2) return [];
		return SEARCH_KEYS.filter(
			(key) => key.startsWith(word.toLowerCase()) && key !== word,
		).map((key) => ({ token: `${key}:`, text: `${before}${key}:` }));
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
							: [];
	return [...new Set(values)]
		.filter((value) => {
			const lower = value.toLowerCase();
			return lower.startsWith(typed) && lower !== typed;
		})
		.slice(0, MAX_SUGGESTIONS)
		.map((value) => {
			const token = `${key}:${quoted(value)}`;
			return { token, text: `${before}${token} ` };
		});
}
