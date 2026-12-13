import { DB, type IssueTypeKind, type tables } from "@smelp/db";

const sql = new DB().sqlite;

type NotesRelease = Pick<
	tables["release"],
	"id" | "name" | "description" | "releaseDate" | "status"
>;

type NotesItem = Pick<
	tables["issue"],
	"id" | "title" | "type" | "workspaceId"
> & {
	/** Its type's kind and place in the project's list of types. */
	kind: IssueTypeKind;
	typePosition: number;
};

// Escapes what would turn a title into a link, emphasis or HTML in a list line,
// the same as the Markdown export.
const inline = (text: string) =>
	text.replace(/[\\`*_[\]<>#|]/g, "\\$&").replace(/\s*\n\s*/g, " ");

/** The completed work items whose fix release this is, in key order. */
export async function completedFixItems(
	releaseId: string,
): Promise<NotesItem[]> {
	return (await sql`
		SELECT issue.id, issue.title, issue.type, issue.workspaceId,
			issue_type.kind, issue_type.position AS typePosition
		FROM issue_release
		JOIN issue ON issue.id = issue_release.issueId
		JOIN issue_type
			ON issue_type.projectId = issue.projectId AND issue_type.name = issue.type
		JOIN state ON state.id = issue.state
		WHERE issue_release.releaseId = ${releaseId}
			AND issue_release.kind = 'fix'
			AND issue.deletedAt IS NULL
			AND state."group" = 'completed'
		ORDER BY issue.projectId,
			CAST(substr(issue.id, instr(issue.id, '-') + 1) AS INTEGER)
	`) as NotesItem[];
}

/**
 * Release notes as Markdown: a heading with the release's name, its date (when
 * it was released, or when it is planned for), its description, then one
 * section per item type in the project's order, epics last as Other,
 * each line the item's key linked to it and its title.
 * Only completed items are named, and empty sections are left out.
 */
export function releaseNotesMarkdown(
	release: NotesRelease,
	items: NotesItem[],
	appUrl: string,
): string {
	const lines = [`# ${inline(release.name)}`, ""];
	if (release.releaseDate) {
		const when = release.status === "released" ? "Released" : "Planned for";
		lines.push(`${when} ${release.releaseDate}`, "");
	}
	if (release.description.trim()) lines.push(release.description.trim(), "");

	const byType = new Map<string, { position: number; items: NotesItem[] }>();
	for (const item of items.filter((item) => item.kind !== "epic")) {
		const section = byType.get(item.type) ?? {
			position: item.typePosition,
			items: [],
		};
		section.items.push(item);
		byType.set(item.type, section);
	}
	const sections = [
		...[...byType]
			.sort(([, a], [, b]) => a.position - b.position)
			.map(([type, { items }]) => ({ heading: type, items })),
		{ heading: "Other", items: items.filter((item) => item.kind === "epic") },
	].filter((section) => section.items.length > 0);

	if (sections.length === 0) {
		lines.push("No completed work items yet.", "");
	}
	for (const section of sections) {
		lines.push(`## ${section.heading}`, "");
		for (const item of section.items) {
			const url = `${appUrl}/${encodeURIComponent(item.workspaceId)}/browse/${encodeURIComponent(item.id)}`;
			lines.push(`- [${item.id}](${url}) ${inline(item.title)}`);
		}
		lines.push("");
	}
	return `${lines.join("\n").trimEnd()}\n`;
}

/** A file name for a release's notes, from its name. */
export function releaseNotesFileName(name: string) {
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9.]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return `release-notes-${slug || "release"}.md`;
}

/** Loads a release's completed items and writes its notes. */
export async function releaseNotes(release: NotesRelease, appUrl: string) {
	const items = await completedFixItems(release.id);
	return {
		markdown: releaseNotesMarkdown(release, items, appUrl),
		fileName: releaseNotesFileName(release.name),
		itemCount: items.length,
	};
}
