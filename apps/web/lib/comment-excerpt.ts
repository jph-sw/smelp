const MENTION = /@\[([^\]\n]{1,80})\]\(user:([a-z0-9]{8,64})\)/g;
const MAX_LENGTH = 200;

/**
 * A comment's Markdown as one line of plain text, for quoting it above a reply.
 * A mention reads as the member's current name, like in the comment itself.
 */
export function commentExcerpt(
	body: string,
	names: ReadonlyMap<string, string>,
): string {
	const text = body
		.replace(
			MENTION,
			(_, typed: string, id: string) => `@${names.get(id) ?? typed}`,
		)
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.|```\w*)\s*/gm, "")
		.replace(/(\*\*|__|~~|`)/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text;
}
