// A word runs to the next space outside quotes, as the API's search parser reads it.
const WORDS = /(?:[^\s"]+|"[^"]*"?)+/g;

// An OR outside every parenthesis. One inside a group already has the group
// keeping it from what follows.
function hasTopLevelOr(words: string[]): boolean {
	let depth = 0;
	for (const word of words) {
		const openers = word.match(/^(?:-?\()*/)?.[0] ?? "";
		depth += openers.replace(/-/g, "").length;
		const closers = word.match(/\)*$/)?.[0].length ?? 0;
		const core = word.slice(openers.length, word.length - closers);
		if (core === "OR" && depth === 0) return true;
		depth = Math.max(0, depth - closers);
	}
	return false;
}

/**
 * The search `query` narrowed by one more filter, like state:"In Progress".
 * Filters side by side all apply, but an OR in the query would take the new
 * filter into its last side, so then the query goes in parentheses. A sort:
 * term can't go inside them, so it stays outside.
 */
export function withFilter(query: string, filter: string): string {
	const words = query.trim().match(WORDS) ?? [];
	if (words.length === 0) return filter;
	if (!hasTopLevelOr(words)) return [...words, filter].join(" ");
	const isSort = (word: string) => /^sort:/i.test(word);
	const rest = words.filter((word) => !isSort(word));
	return [`(${rest.join(" ")})`, filter, ...words.filter(isSort)].join(" ");
}
