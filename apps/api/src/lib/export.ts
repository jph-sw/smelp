import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { requireProjectPermission } from "./access";
import { appUrl } from "./app-url";
import { csvRow, inertCsvText } from "./csv";
import {
	customFieldsOfProject,
	type ParsedCustomField,
	type ReadableCustomFields,
	type ReadableCustomFieldValue,
	readableCustomFieldsOfIssues,
} from "./custom-field-values";
import { markdownZipStream } from "./export-markdown";
import { readBody } from "./read-body";

const sql = new DB().sqlite;

export const EXPORT_FORMATS = ["csv", "json", "md"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

// Rows are read and written a page at a time, so a big project never sits in memory whole.
export const PAGE_SIZE = 500;
// Room for about a hundred thousand keys, the most a filtered export can ask for.
const MAX_KEYS_BYTES = 2 * 1024 * 1024;

export type Row = Pick<
	tables["issue"],
	| "id"
	| "title"
	| "description"
	| "type"
	| "priority"
	| "parentId"
	| "estimate"
	| "dueDate"
	| "createdAt"
	| "updatedAt"
	| "rank"
> & {
	stateName: string;
	stateGroup: string;
	resolutionName: string | null;
	assigneeName: string | null;
	createdByName: string | null;
	cycleName: string | null;
	moduleName: string | null;
	labelNames: string | null;
	/** JSON arrays of release names, in the project's release order. */
	fixReleaseNames: string;
	affectsReleaseNames: string;
};

export type ExportedItem = {
	key: string;
	title: string;
	type: string;
	state: string;
	stateGroup: string;
	/** Why a completed or cancelled item was closed, by name. */
	resolution: string | null;
	priority: string;
	assignee: string | null;
	parent: string | null;
	labels: string[];
	cycle: string | null;
	module: string | null;
	/** The releases that ship the item, by name. */
	fixReleases: string[];
	/** The releases a bug was found in, by name. */
	affectsReleases: string[];
	estimate: number | null;
	dueDate: string | null;
	createdAt: string;
	updatedAt: string;
	createdBy: string | null;
	url: string;
	description: string;
	/** Every custom field of the project by name, null where the item has no value. */
	fields: ReadableCustomFields;
};

const CSV_COLUMNS = [
	"Key",
	"Title",
	"Type",
	"State",
	"State group",
	"Resolution",
	"Priority",
	"Assignee",
	"Parent",
	"Labels",
	"Cycle",
	"Module",
	"Fix release",
	"Affects release",
	"Estimate",
	"Due date",
	"Created",
	"Updated",
	"Created by",
	"URL",
	"Description",
];

// A field named like a built-in column gets a prefix, so every header is told apart.
function csvColumns(fields: ParsedCustomField[]) {
	const taken = new Set(CSV_COLUMNS.map((column) => column.toLowerCase()));
	return [
		...CSV_COLUMNS,
		...fields.map((field) =>
			inertCsvText(
				taken.has(field.name.toLowerCase())
					? `Field: ${field.name}`
					: field.name,
			),
		),
	];
}

function csvFieldValue(value: ReadableCustomFieldValue | null) {
	if (value === null || typeof value === "number") return value;
	if (typeof value === "boolean") return value ? "Yes" : "No";
	return inertCsvText(Array.isArray(value) ? value.join("; ") : value);
}

function csvLine(item: ExportedItem, fields: ParsedCustomField[]) {
	const text = (value: string | null) =>
		value === null ? null : inertCsvText(value);
	return csvRow([
		item.key,
		text(item.title),
		item.type,
		text(item.state),
		item.stateGroup,
		text(item.resolution),
		item.priority,
		text(item.assignee),
		item.parent,
		text(item.labels.join("; ")),
		text(item.cycle),
		text(item.module),
		text(item.fixReleases.join("; ")),
		text(item.affectsReleases.join("; ")),
		item.estimate,
		item.dueDate,
		item.createdAt,
		item.updatedAt,
		text(item.createdBy),
		item.url,
		text(item.description),
		...fields.map((field) => csvFieldValue(item.fields[field.name] ?? null)),
	]);
}

// Label names are joined with a control character no name can hold, then split again.
const LABEL_SEPARATOR = "\u001f";

// Release names can hold any character, so they travel as a JSON array.
const releaseNames = (kind: "fix" | "affects") => sql`(
	SELECT json_group_array(name) FROM (
		SELECT release.name FROM issue_release
		JOIN release ON release.id = issue_release.releaseId
		WHERE issue_release.issueId = issue.id AND issue_release.kind = ${kind}
		ORDER BY release.position, release.id
	)
)`;

export async function pageOf(projectId: string, after: Row | undefined) {
	const cursor = after
		? sql`AND (issue.rank, issue.id) > (${after.rank}, ${after.id})`
		: sql``;
	return (await sql`
		SELECT
			issue.id, issue.title, issue.description, issue.type, issue.priority,
			issue.parentId, issue.estimate, issue.dueDate, issue.createdAt,
			issue.updatedAt, issue.rank,
			state.name AS stateName,
			state."group" AS stateGroup,
			resolution.name AS resolutionName,
			assignee.displayName AS assigneeName,
			creator.displayName AS createdByName,
			cycle.name AS cycleName,
			module.name AS moduleName,
			(
				SELECT group_concat(name, ${LABEL_SEPARATOR}) FROM (
					SELECT label.name FROM issue_label
					JOIN label ON label.id = issue_label.labelId
					WHERE issue_label.issueId = issue.id
					ORDER BY label.name COLLATE NOCASE, label.id
				)
			) AS labelNames,
			${releaseNames("fix")} AS fixReleaseNames,
			${releaseNames("affects")} AS affectsReleaseNames
		FROM issue
		JOIN state ON state.id = issue.state
		LEFT JOIN resolution ON resolution.id = issue.resolutionId
		LEFT JOIN auth_user assignee ON assignee.id = issue.assignee
		LEFT JOIN auth_user creator ON creator.id = issue.createdBy
		LEFT JOIN cycle ON cycle.id = issue.cycleId
		LEFT JOIN module ON module.id = issue.moduleId
		WHERE issue.projectId = ${projectId}
			AND issue.deletedAt IS NULL
			${cursor}
		ORDER BY issue.rank, issue.id
		LIMIT ${PAGE_SIZE}
	`) as Row[];
}

export const toItem =
	(baseUrl: string, workspaceId: string) =>
	(row: Row, fields: ReadableCustomFields): ExportedItem => ({
		key: row.id,
		title: row.title,
		type: row.type,
		state: row.stateName,
		stateGroup: row.stateGroup,
		resolution: row.resolutionName,
		priority: row.priority,
		assignee: row.assigneeName,
		parent: row.parentId,
		labels: row.labelNames ? row.labelNames.split(LABEL_SEPARATOR) : [],
		cycle: row.cycleName,
		module: row.moduleName,
		fixReleases: JSON.parse(row.fixReleaseNames) as string[],
		affectsReleases: JSON.parse(row.affectsReleaseNames) as string[],
		estimate: row.estimate,
		dueDate: row.dueDate,
		createdAt: new Date(row.createdAt).toISOString(),
		updatedAt: new Date(row.updatedAt).toISOString(),
		createdBy: row.createdByName,
		url: `${baseUrl}/${encodeURIComponent(workspaceId)}/browse/${encodeURIComponent(row.id)}`,
		description: row.description,
		fields,
	});

/** A page of rows as items, with their custom field values read as words. */
export async function itemsOf(
	rows: Row[],
	fields: ParsedCustomField[],
	item: ReturnType<typeof toItem>,
) {
	const read = await readableCustomFieldsOfIssues(
		fields,
		rows.map((row) => row.id),
	);
	return rows.map((row) => item(row, read(row.id)));
}

/** Like exportStream's rows, as pages of items for the Markdown bundle. */
async function* itemPages(
	project: tables["project"],
	baseUrl: string,
	keys: Set<string> | null,
) {
	const item = toItem(baseUrl, project.workspaceId);
	const fields = await customFieldsOfProject(project.id);
	let rows: Row[] = [];
	do {
		rows = await pageOf(project.id, rows.at(-1));
		yield await itemsOf(
			rows.filter((row) => !keys || keys.has(row.id)),
			fields,
			item,
		);
	} while (rows.length === PAGE_SIZE);
}

/** The project's items in backlog order, a page at a time, optionally only the given keys. */
function exportStream(
	project: tables["project"],
	format: Exclude<ExportFormat, "md">,
	baseUrl: string,
	keys: Set<string> | null,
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
				// The byte order mark tells Excel the file is UTF-8.
				text = format === "csv" ? `﻿${csvRow(csvColumns(fields))}` : "[";
			}
			const rows = await pageOf(project.id, last);
			last = rows.at(-1);
			const items = await itemsOf(
				rows.filter((row) => !keys || keys.has(row.id)),
				fields,
				item,
			);
			for (const exported of items) {
				if (format === "csv") {
					text += csvLine(exported, fields);
				} else {
					text += `${written === 0 ? "\n" : ",\n"}${JSON.stringify(exported)}`;
				}
				written += 1;
			}
			if (rows.length < PAGE_SIZE) {
				if (format === "json") text += written === 0 ? "]\n" : "\n]\n";
				controller.enqueue(encoder.encode(text));
				controller.close();
				return;
			}
			controller.enqueue(encoder.encode(text));
		},
	});
}

const fail = (status: number, message: string) =>
	new Response(message, { status });

// A filtered export names its items in a form field, separated by whitespace or commas.
async function requestedKeys(request: Request) {
	const site = request.headers.get("sec-fetch-site");
	if (site && site !== "same-origin" && site !== "none") {
		return fail(403, "Exports must come from the smelp web app");
	}
	const body = await readBody(request, MAX_KEYS_BYTES);
	if (body === null) return fail(413, "Too many work items asked for");
	const keys = new URLSearchParams(body.toString("utf8")).get("keys") ?? "";
	return new Set(keys.split(/[\s,]+/).filter(Boolean));
}

/**
 * GET exports every item of the project. POST exports only the items named in a
 * `keys` form field, which is how the board downloads what its filters show.
 * Anyone who can read the project can export it, the same as reading its board.
 */
export async function projectExportResponse(
	request: Request,
	projectId: string,
	format: string,
) {
	try {
		if (request.method !== "GET" && request.method !== "POST") {
			return fail(405, "Method not allowed");
		}
		if (!(EXPORT_FORMATS as readonly string[]).includes(format)) {
			return fail(404, "Not found");
		}
		const { project } = await requireProjectPermission(
			request.headers,
			projectId,
			"space:read",
			{ public: true },
		);

		let keys: Set<string> | null = null;
		if (request.method === "POST") {
			const requested = await requestedKeys(request);
			if (requested instanceof Response) return requested;
			keys = requested;
		}

		const exportFormat = format as ExportFormat;
		const baseUrl = appUrl(request);
		const fileName = (
			exportFormat === "md"
				? `${project.id}-work-items-markdown.zip`
				: `${project.id}-work-items.${exportFormat}`
		).replace(/[^\w.-]/g, "_");
		return new Response(
			exportFormat === "md"
				? markdownZipStream(project, baseUrl, itemPages(project, baseUrl, keys))
				: exportStream(project, exportFormat, baseUrl, keys),
			{
				headers: {
					"Content-Type": {
						csv: "text/csv; charset=utf-8",
						json: "application/json; charset=utf-8",
						md: "application/zip",
					}[exportFormat],
					"Content-Disposition": `attachment; filename="${fileName}"`,
					"X-Content-Type-Options": "nosniff",
					"Content-Security-Policy": "default-src 'none'; sandbox",
				},
			},
		);
	} catch (error) {
		if (error instanceof ORPCError) return fail(error.status, error.message);
		throw error;
	}
}
