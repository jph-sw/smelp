import { DB, type tables } from "@smelp/db";
import type { ExportedItem } from "./export";
import { mentionedUserIds, plainMentions } from "./mentions";
import { zipWriter } from "./zip";

const sql = new DB().sqlite;

type Comment = Pick<
	tables["comment"],
	"issueId" | "body" | "createdAt" | "editedAt"
> & {
	authorName: string | null;
	/** Set when it answers an earlier comment that is still there. */
	replyToCreatedAt: number | null;
	replyToAuthorName: string | null;
};
type Attachment = Pick<
	tables["attachment"],
	"id" | "issueId" | "name" | "size"
>;

function groupBy<T extends { issueId: string }>(rows: T[]) {
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		const group = groups.get(row.issueId);
		if (group) group.push(row);
		else groups.set(row.issueId, [row]);
	}
	return groups;
}

async function commentsOf(keys: string[]) {
	return groupBy(
		(await sql`
			SELECT comment.issueId, comment.body, comment.createdAt, comment.editedAt,
				auth_user.displayName AS authorName,
				parent.createdAt AS replyToCreatedAt,
				parentAuthor.displayName AS replyToAuthorName
			FROM comment
			LEFT JOIN auth_user ON auth_user.id = comment.authorId
			LEFT JOIN comment parent ON parent.id = comment.replyToId
			LEFT JOIN auth_user parentAuthor ON parentAuthor.id = parent.authorId
			WHERE comment.issueId IN ${sql(keys)}
			ORDER BY comment.createdAt, comment.id
		`) as Comment[],
	);
}

async function attachmentsOf(keys: string[]) {
	return groupBy(
		(await sql`
			SELECT id, issueId, name, size FROM attachment
			WHERE issueId IN ${sql(keys)}
			ORDER BY createdAt, id
		`) as Attachment[],
	);
}

// Mentions read as the current name of the member they point at, never as the name
// typed into them, the same as in notification emails.
async function memberNames(spaceId: string, texts: string[]) {
	const ids = [...new Set(texts.flatMap(mentionedUserIds))];
	if (ids.length === 0) return new Map<string, string>();
	const rows = (await sql`
		SELECT u.id, u.displayName FROM auth_user u
		JOIN auth_space_member m ON m.spaceId = ${spaceId} AND m.userId = u.id
		WHERE u.id IN ${sql(ids)}
	`) as Pick<tables["auth_user"], "id" | "displayName">[];
	return new Map(rows.map((row) => [row.id, row.displayName]));
}

// A JSON string is also a valid YAML double-quoted string.
const yaml = (value: string | number | boolean | null | string[]) =>
	value === null ? "null" : JSON.stringify(value);

// Escapes what would turn a title into a link, emphasis or HTML in a list line.
const inline = (text: string) =>
	text.replace(/[\\`*_[\]<>#|]/g, "\\$&").replace(/\s*\n\s*/g, " ");

function fileSize(bytes: number) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const utc = (at: number) =>
	`${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

// Custom fields sit under one key, so a field named like a built-in property can't clash.
function fieldLines(fields: ExportedItem["fields"]) {
	const entries = Object.entries(fields);
	if (entries.length === 0) return [];
	return [
		"fields:",
		...entries.map(([name, value]) => `  ${yaml(name)}: ${yaml(value)}`),
	];
}

export function itemMarkdown(
	item: ExportedItem,
	comments: Comment[],
	attachments: Attachment[],
	names: ReadonlyMap<string, string>,
	baseUrl: string,
) {
	// Images and files in the text point at the server, so they still open outside smelp.
	const text = (body: string) =>
		plainMentions(body, names)
			.replaceAll("](/api/attachments/", `](${baseUrl}/api/attachments/`)
			.trim();
	const lines = [
		"---",
		`key: ${yaml(item.key)}`,
		`title: ${yaml(item.title)}`,
		`type: ${yaml(item.type)}`,
		`state: ${yaml(item.state)}`,
		`resolution: ${yaml(item.resolution)}`,
		`priority: ${yaml(item.priority)}`,
		`assignee: ${yaml(item.assignee)}`,
		`parent: ${yaml(item.parent)}`,
		`labels: ${yaml(item.labels)}`,
		`cycle: ${yaml(item.cycle)}`,
		`module: ${yaml(item.module)}`,
		`fix_releases: ${yaml(item.fixReleases)}`,
		`affects_releases: ${yaml(item.affectsReleases)}`,
		`estimate: ${yaml(item.estimate)}`,
		`due: ${yaml(item.dueDate)}`,
		`created: ${yaml(item.createdAt)}`,
		`updated: ${yaml(item.updatedAt)}`,
		`created_by: ${yaml(item.createdBy)}`,
		`url: ${yaml(item.url)}`,
		...fieldLines(item.fields),
		"---",
		"",
		`# ${inline(item.title)}`,
		"",
	];
	const description = text(item.description);
	if (description) lines.push(description, "");
	if (attachments.length > 0) {
		lines.push("## Attachments", "");
		for (const file of attachments) {
			const url = `${baseUrl}/api/attachments/${encodeURIComponent(file.id)}`;
			lines.push(`- [${inline(file.name)}](${url}) (${fileSize(file.size)})`);
		}
		lines.push("");
	}
	if (comments.length > 0) {
		lines.push("## Comments", "");
		for (const comment of comments) {
			const edited = comment.editedAt ? " (edited)" : "";
			lines.push(
				`### ${inline(comment.authorName ?? "Deleted user")}, ${utc(comment.createdAt)}${edited}`,
				"",
			);
			if (comment.replyToCreatedAt !== null) {
				lines.push(
					`In reply to ${inline(comment.replyToAuthorName ?? "Deleted user")}, ${utc(comment.replyToCreatedAt)}`,
					"",
				);
			}
			lines.push(text(comment.body), "");
		}
	}
	return `${lines.join("\n").trimEnd()}\n`;
}

const fileName = (key: string) => `${key.replace(/[^\w.-]/g, "_")}.md`;

/**
 * A zip of one Markdown file per item, plus an index.md listing them, written a page
 * of items at a time so a big project never sits in memory whole.
 */
export function markdownZipStream(
	project: tables["project"],
	baseUrl: string,
	pages: AsyncIterator<ExportedItem[]>,
) {
	const zip = zipWriter();
	const index = [`# ${inline(project.name)}`, ""];
	let newest = 0;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			// Every pull enqueues something, or a reader waiting on it would stall.
			let page = await pages.next();
			while (!page.done && page.value.length === 0) page = await pages.next();
			if (page.done) {
				index.push("");
				const modified = newest ? new Date(newest) : new Date();
				controller.enqueue(zip.file("index.md", index.join("\n"), modified));
				controller.enqueue(zip.end());
				controller.close();
				return;
			}
			const items = page.value;
			const keys = items.map((item) => item.key);
			const [comments, attachments] = await Promise.all([
				commentsOf(keys),
				attachmentsOf(keys),
			]);
			const names = await memberNames(project.spaceId, [
				...items.map((item) => item.description),
				...[...comments.values()].flat().map((comment) => comment.body),
			]);
			for (const item of items) {
				const updated = Date.parse(item.updatedAt);
				newest = Math.max(newest, updated);
				const markdown = itemMarkdown(
					item,
					comments.get(item.key) ?? [],
					attachments.get(item.key) ?? [],
					names,
					baseUrl,
				);
				controller.enqueue(
					zip.file(fileName(item.key), markdown, new Date(updated)),
				);
				index.push(
					`- [${item.key}](${fileName(item.key)}) ${inline(item.title)} (${inline(item.state)})`,
				);
			}
		},
	});
}
