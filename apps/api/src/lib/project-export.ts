import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import {
	readableProjectIds,
	requireProjectPermission,
	type Viewer,
} from "./access";
import { appUrl } from "./app-url";
import {
	customFieldsOfProject,
	type ParsedCustomField,
} from "./custom-field-values";
import {
	type ExportedItem,
	itemsOf,
	PAGE_SIZE,
	pageOf,
	type Row,
	toItem,
} from "./export";
import { parseRequiredFields } from "./workflow-required-fields";

const sql = new DB().sqlite;

/** Bumped when a field changes meaning, so a reader can tell exports apart. */
const EXPORT_VERSION = 1;

const iso = (time: number | null) =>
	time === null ? null : new Date(time).toISOString();

export type ExportedComment = {
	id: string;
	author: string | null;
	body: string;
	createdAt: string;
	editedAt: string | null;
	/** The id of the earlier comment on the same item this one answers. */
	replyTo: string | null;
};

export type ExportedRelation = {
	/** How it reads from this item: blocks, blocked_by, relates, duplicates or duplicated_by. */
	kind: string;
	item: string;
	createdAt: string;
};

const INVERSE: Record<string, string> = {
	blocks: "blocked_by",
	relates: "relates",
	duplicates: "duplicated_by",
};

export type ExportedLink = {
	url: string;
	title: string | null;
	createdBy: string | null;
	createdAt: string;
};

export type ExportedAttachment = {
	name: string;
	size: number;
	contentType: string;
	/** The comment it was added to, or null when it sits on the item itself. */
	comment: string | null;
	uploadedBy: string | null;
	createdAt: string;
	url: string;
};

export type ExportedFullItem = ExportedItem & {
	comments: ExportedComment[];
	relations: ExportedRelation[];
	links: ExportedLink[];
	watchers: string[];
	attachments: ExportedAttachment[];
};

async function projectHead(
	project: tables["project"],
	baseUrl: string,
	fields: ParsedCustomField[],
	showEmails: boolean,
) {
	const [people] = (await sql`
		SELECT lead.displayName AS lead, assignee.displayName AS defaultAssignee
		FROM project
		LEFT JOIN auth_user lead ON lead.id = project.leadUserId
		LEFT JOIN auth_user assignee ON assignee.id = project.defaultAssigneeUserId
		WHERE project.id = ${project.id}
	`) as { lead: string | null; defaultAssignee: string | null }[];
	const states = (await sql`
		SELECT name, "group", color, isDefault, position, wipLimit, requiredFields
		FROM state
		WHERE projectId = ${project.id}
		ORDER BY position, id
	`) as Pick<
		tables["state"],
		| "name"
		| "group"
		| "color"
		| "isDefault"
		| "position"
		| "wipLimit"
		| "requiredFields"
	>[];
	const movers = await moversOf(project.id, showEmails);
	const resolutions = (await sql`
		SELECT name FROM resolution WHERE projectId = ${project.id}
		ORDER BY position, rowid
	`) as Pick<tables["resolution"], "name">[];
	const labels = (await sql`
		SELECT name, color FROM label WHERE projectId = ${project.id}
		ORDER BY name COLLATE NOCASE, id
	`) as Pick<tables["label"], "name" | "color">[];
	const cycles = (await sql`
		SELECT name, startDate, endDate, goal FROM cycle
		WHERE projectId = ${project.id}
		ORDER BY startDate, id
	`) as Pick<tables["cycle"], "name" | "startDate" | "endDate" | "goal">[];
	const modules = (await sql`
		SELECT module.name, module.description, module.targetDate,
			lead.displayName AS lead
		FROM module
		LEFT JOIN auth_user lead ON lead.id = module.leadId
		WHERE module.projectId = ${project.id}
		ORDER BY module.name COLLATE NOCASE, module.id
	`) as (Pick<tables["module"], "name" | "description" | "targetDate"> & {
		lead: string | null;
	})[];
	const releases = (await sql`
		SELECT name, description, status, startDate, releaseDate FROM release
		WHERE projectId = ${project.id}
		ORDER BY position, id
	`) as Pick<
		tables["release"],
		"name" | "description" | "status" | "startDate" | "releaseDate"
	>[];
	return {
		format: "smelp-project-export",
		version: EXPORT_VERSION,
		exportedAt: new Date().toISOString(),
		project: {
			key: project.id,
			name: project.name,
			description: project.description,
			access: project.access,
			icon: project.icon,
			workspace: project.workspaceId,
			lead: people?.lead ?? null,
			defaultAssignee: people?.defaultAssignee ?? null,
			createdAt: iso(project.createdAt),
			archivedAt: iso(project.archivedAt),
			url: `${baseUrl}/${encodeURIComponent(project.workspaceId)}/projects/${encodeURIComponent(project.id)}`,
		},
		states: states.map((state, index) => ({
			...state,
			isDefault: Boolean(state.isDefault),
			requiredFields: parseRequiredFields(state.requiredFields),
			...movers[index],
		})),
		resolutions: resolutions.map((resolution) => resolution.name),
		labels,
		cycles,
		modules,
		releases,
		fields: fields.map((field) => ({
			name: field.name,
			type: field.type,
			options: field.options.map((option) => option.name),
		})),
	};
}

/**
 * Who may move items into each state, in the states' export order. Named
 * people carry their email, which an import matches them by, except for
 * someone reading a public project from outside it.
 */
async function moversOf(projectId: string, showEmails: boolean) {
	const rows = (await sql`
		SELECT state.movableBy, (
			SELECT json_group_array(json_object(
				'name', auth_user.displayName,
				'email', CASE WHEN ${showEmails ? 1 : 0} THEN auth_user.email END
			))
			FROM (
				SELECT auth_user.displayName, auth_user.email
				FROM state_mover JOIN auth_user ON auth_user.id = state_mover.userId
				WHERE state_mover.stateId = state.id
				ORDER BY auth_user.displayName COLLATE NOCASE, auth_user.id
			) auth_user
		) AS movers
		FROM state WHERE projectId = ${projectId}
		ORDER BY position, id
	`) as (Pick<tables["state"], "movableBy"> & { movers: string })[];
	return rows.map((row) => ({
		movableBy: row.movableBy,
		movers: JSON.parse(row.movers) as { name: string; email: string | null }[],
	}));
}

function groupBy<T extends { issueId: string }>(rows: T[]) {
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		const group = groups.get(row.issueId);
		if (group) group.push(row);
		else groups.set(row.issueId, [row]);
	}
	return groups;
}

/** Everything hanging off one page of items, read in one query per kind. */
async function detailsOf(ids: string[], baseUrl: string, viewer: Viewer) {
	const page = JSON.stringify(ids);
	const comments = (await sql`
		SELECT comment.id, comment.issueId, comment.body, comment.createdAt,
			comment.editedAt, comment.replyToId, author.displayName AS author
		FROM comment
		LEFT JOIN auth_user author ON author.id = comment.authorId
		WHERE comment.issueId IN (SELECT value FROM json_each(${page}))
		ORDER BY comment.createdAt, comment.rowid
	`) as (Pick<
		tables["comment"],
		"id" | "issueId" | "body" | "createdAt" | "editedAt" | "replyToId"
	> & { author: string | null })[];
	// A relation shows on both of its items, as the item page does, and one to an
	// item in a project the viewer can't read is left out, as if not there.
	const relationRows = (await sql`
		SELECT ends.issueId, issue_relation.type, issue_relation.sourceId,
			issue_relation.createdAt, other.id AS otherId,
			other.projectId AS otherProjectId
		FROM (SELECT value AS issueId FROM json_each(${page})) ends
		JOIN issue_relation
			ON issue_relation.sourceId = ends.issueId
			OR issue_relation.targetId = ends.issueId
		JOIN issue other ON other.id = CASE
			WHEN issue_relation.sourceId = ends.issueId THEN issue_relation.targetId
			ELSE issue_relation.sourceId
		END AND other.deletedAt IS NULL
		ORDER BY issue_relation.createdAt, issue_relation.rowid
	`) as (Pick<tables["issue_relation"], "type" | "sourceId" | "createdAt"> & {
		issueId: string;
		otherId: string;
		otherProjectId: string;
	})[];
	const readable = await readableProjectIds(
		viewer,
		relationRows.map((row) => row.otherProjectId),
	);
	const relations = relationRows.filter((row) =>
		readable.has(row.otherProjectId),
	);
	const links = (await sql`
		SELECT issue_link.issueId, issue_link.url, issue_link.title,
			issue_link.createdAt, creator.displayName AS createdBy
		FROM issue_link
		LEFT JOIN auth_user creator ON creator.id = issue_link.createdBy
		WHERE issue_link.issueId IN (SELECT value FROM json_each(${page}))
		ORDER BY issue_link.createdAt, issue_link.rowid
	`) as (Pick<
		tables["issue_link"],
		"issueId" | "url" | "title" | "createdAt"
	> & {
		createdBy: string | null;
	})[];
	const watchers = (await sql`
		SELECT issue_watcher.issueId, watcher.displayName AS name
		FROM issue_watcher
		JOIN auth_user watcher ON watcher.id = issue_watcher.userId
		WHERE issue_watcher.issueId IN (SELECT value FROM json_each(${page}))
		ORDER BY watcher.displayName COLLATE NOCASE, watcher.id
	`) as { issueId: string; name: string }[];
	const attachments = (await sql`
		SELECT attachment.id, attachment.issueId, attachment.commentId,
			attachment.name, attachment.size, attachment.contentType,
			attachment.createdAt, uploader.displayName AS uploadedBy
		FROM attachment
		LEFT JOIN auth_user uploader ON uploader.id = attachment.uploaderId
		WHERE attachment.issueId IN (SELECT value FROM json_each(${page}))
		ORDER BY attachment.createdAt, attachment.rowid
	`) as (Pick<
		tables["attachment"],
		| "id"
		| "issueId"
		| "commentId"
		| "name"
		| "size"
		| "contentType"
		| "createdAt"
	> & { uploadedBy: string | null })[];

	const byItem = {
		comments: groupBy(comments),
		relations: groupBy(relations),
		links: groupBy(links),
		watchers: groupBy(watchers),
		attachments: groupBy(attachments),
	};
	return (id: string) => ({
		comments: (byItem.comments.get(id) ?? []).map(
			(comment): ExportedComment => ({
				id: comment.id,
				author: comment.author,
				body: comment.body,
				createdAt: new Date(comment.createdAt).toISOString(),
				editedAt: iso(comment.editedAt),
				replyTo: comment.replyToId,
			}),
		),
		relations: (byItem.relations.get(id) ?? []).map(
			(relation): ExportedRelation => ({
				kind:
					relation.sourceId === id
						? relation.type
						: (INVERSE[relation.type] ?? relation.type),
				item: relation.otherId,
				createdAt: new Date(relation.createdAt).toISOString(),
			}),
		),
		links: (byItem.links.get(id) ?? []).map(
			(link): ExportedLink => ({
				url: link.url,
				title: link.title,
				createdBy: link.createdBy,
				createdAt: new Date(link.createdAt).toISOString(),
			}),
		),
		watchers: (byItem.watchers.get(id) ?? []).map((watcher) => watcher.name),
		attachments: (byItem.attachments.get(id) ?? []).map(
			(attachment): ExportedAttachment => ({
				name: attachment.name,
				size: attachment.size,
				contentType: attachment.contentType,
				comment: attachment.commentId,
				uploadedBy: attachment.uploadedBy,
				createdAt: new Date(attachment.createdAt).toISOString(),
				url: `${baseUrl}/api/attachments/${encodeURIComponent(attachment.id)}`,
			}),
		),
	});
}

/** One JSON document: the project's setup first, then its items a page at a time. */
function fullExportStream(
	project: tables["project"],
	baseUrl: string,
	viewer: Viewer,
	showEmails: boolean,
) {
	const encoder = new TextEncoder();
	const item = toItem(baseUrl, project.workspaceId);
	let fields: ParsedCustomField[] = [];
	let last: Row | undefined;
	let started = false;
	let written = 0;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			let text = "";
			if (!started) {
				started = true;
				fields = await customFieldsOfProject(project.id);
				const head = JSON.stringify(
					await projectHead(project, baseUrl, fields, showEmails),
					null,
					"\t",
				);
				text = `${head.slice(0, -2)},\n\t"items": [`;
			}
			const rows = await pageOf(project.id, last);
			last = rows.at(-1);
			const details = await detailsOf(
				rows.map((row) => row.id),
				baseUrl,
				viewer,
			);
			for (const exported of await itemsOf(rows, fields, item)) {
				const full: ExportedFullItem = {
					...exported,
					...details(exported.key),
				};
				text += `${written === 0 ? "\n" : ",\n"}\t\t${JSON.stringify(full)}`;
				written += 1;
			}
			if (rows.length < PAGE_SIZE) {
				text += written === 0 ? "]\n}\n" : "\n\t]\n}\n";
				controller.enqueue(encoder.encode(text));
				controller.close();
				return;
			}
			controller.enqueue(encoder.encode(text));
		},
	});
}

/**
 * The whole project as one JSON file: its states, labels, cycles, modules and releases,
 * and every item with its comments, relations, links, watchers and attachments.
 * Attachments are listed with their download address, not their bytes.
 * Gated like the item export: anyone who can read the board can download it.
 */
export async function projectFullExportResponse(
	request: Request,
	projectId: string,
) {
	try {
		if (request.method !== "GET") {
			return new Response("Method not allowed", { status: 405 });
		}
		const { project, viewer, access } = await requireProjectPermission(
			request.headers,
			projectId,
			"space:read",
			{ public: true },
		);
		const fileName = `${project.id}-project.json`.replace(/[^\w.-]/g, "_");
		return new Response(
			fullExportStream(
				project,
				appUrl(request),
				viewer,
				access.kind !== "public",
			),
			{
				headers: {
					"Content-Type": "application/json; charset=utf-8",
					"Content-Disposition": `attachment; filename="${fileName}"`,
					"X-Content-Type-Options": "nosniff",
					"Content-Security-Policy": "default-src 'none'; sandbox",
				},
			},
		);
	} catch (error) {
		if (error instanceof ORPCError) {
			return new Response(error.message, { status: error.status });
		}
		throw error;
	}
}
