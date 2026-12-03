import { ORPCError } from "@orpc/server";
import { DB, DEFAULTS, type tables } from "@smelp/db";
import { SQL } from "bun";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { base } from "../orpc";

const sql = new DB().sqlite;

const MAX_LABELS_PER_TEMPLATE = 50;

const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60));
const Description = v.pipe(v.string(), v.maxLength(20_000));
const IssueType = v.picklist(DEFAULTS.ISSUE_TYPES);
const IssuePriority = v.picklist(DEFAULTS.ISSUE_PRIORITIES);
const LabelIds = v.pipe(
	v.array(v.string()),
	v.maxLength(MAX_LABELS_PER_TEMPLATE),
);
const NonEmpty = v.pipe(v.string(), v.minLength(1));

export type IssueTemplate = tables["issue_template"] & { labelIds: string[] };

// Asking about a project the viewer can't read looks the same as asking about one
// that doesn't exist, so private projects don't give themselves away.
async function requireReadableProject(headers: Headers, projectId: string) {
	await requireProjectPermission(headers, projectId, "space:read", {
		public: true,
	});
}

// Same rule as the project's labels and states: it takes someone who can update
// the project.
async function requireManageableProject(headers: Headers, projectId: string) {
	await requireUser(headers);
	await requireReadableProject(headers, projectId);
	return requireProjectPermission(headers, projectId, "space:update");
}

async function requireManageableTemplate(headers: Headers, templateId: string) {
	const found = (
		await sql`SELECT * FROM issue_template WHERE id = ${templateId}`
	)[0] as tables["issue_template"] | undefined;
	if (!found) {
		await requireUser(headers);
		throw new ORPCError("NOT_FOUND");
	}
	await requireManageableProject(headers, found.projectId);
	return found;
}

const isDuplicateName = (error: unknown) =>
	error instanceof SQL.SQLiteError && error.code === "SQLITE_CONSTRAINT_UNIQUE";

const duplicateName = () =>
	new ORPCError("CONFLICT", {
		message: "A template with this name already exists in the project",
	});

async function writeLabels(
	tx: SQL,
	template: Pick<tables["issue_template"], "id" | "projectId">,
	labelIds: string[],
) {
	const wanted = [...new Set(labelIds)];
	if (wanted.length > 0) {
		const found = (await tx`
			SELECT id FROM label
			WHERE projectId = ${template.projectId} AND id IN ${tx(wanted)}
		`) as Pick<tables["label"], "id">[];
		if (found.length !== wanted.length) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Labels must belong to the template's project",
			});
		}
	}
	await tx`DELETE FROM issue_template_label WHERE templateId = ${template.id}`;
	if (wanted.length > 0) {
		const rows: tables["issue_template_label"][] = wanted.map((labelId) => ({
			templateId: template.id,
			labelId,
		}));
		await tx`INSERT INTO issue_template_label ${tx(rows)}`;
	}
}

async function withLabels(
	templates: tables["issue_template"][],
): Promise<IssueTemplate[]> {
	if (templates.length === 0) return [];
	const links = (await sql`
		SELECT issue_template_label.templateId, issue_template_label.labelId
		FROM issue_template_label
		JOIN label ON label.id = issue_template_label.labelId
		WHERE issue_template_label.templateId IN ${sql(templates.map((t) => t.id))}
		ORDER BY label.name COLLATE NOCASE, label.id
	`) as tables["issue_template_label"][];
	return templates.map((template) => ({
		...template,
		labelIds: links
			.filter((link) => link.templateId === template.id)
			.map((link) => link.labelId),
	}));
}

/** A project's templates, by name. The first of a type is that type's default. */
export async function projectTemplates(projectId: string) {
	return withLabels(
		(await sql`
			SELECT * FROM issue_template
			WHERE projectId = ${projectId}
			ORDER BY name COLLATE NOCASE, id
		`) as tables["issue_template"][],
	);
}

async function templateById(id: string) {
	const [found] = await withLabels(
		(await sql`
			SELECT * FROM issue_template WHERE id = ${id}
		`) as tables["issue_template"][],
	);
	if (!found) throw new ORPCError("NOT_FOUND");
	return found;
}

export const findIssueTemplates = base
	.input(v.object({ projectId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireReadableProject(context.headers, input.projectId);
		return projectTemplates(input.projectId);
	});

export const createIssueTemplate = base
	.input(
		v.object({
			projectId: NonEmpty,
			name: Name,
			type: IssueType,
			description: v.optional(Description, ""),
			priority: v.optional(IssuePriority, "none"),
			labelIds: v.optional(LabelIds, []),
		}),
	)
	.handler(async ({ input, context }) => {
		const { project } = await requireManageableProject(
			context.headers,
			input.projectId,
		);
		const now = Date.now();
		const template: tables["issue_template"] = {
			id: crypto.randomUUID(),
			projectId: project.id,
			name: input.name,
			type: input.type,
			description: input.description,
			priority: input.priority,
			createdAt: now,
			updatedAt: now,
		};
		try {
			await sql.begin(async (tx) => {
				await tx`INSERT INTO issue_template ${tx(template)}`;
				await writeLabels(tx, template, input.labelIds);
			});
		} catch (error) {
			if (isDuplicateName(error)) throw duplicateName();
			throw error;
		}
		return templateById(template.id);
	});

export const updateIssueTemplate = base
	.input(
		v.object({
			id: NonEmpty,
			name: v.optional(Name),
			type: v.optional(IssueType),
			description: v.optional(Description),
			priority: v.optional(IssuePriority),
			labelIds: v.optional(LabelIds),
		}),
	)
	.handler(async ({ input, context }) => {
		const old = await requireManageableTemplate(context.headers, input.id);
		const next: tables["issue_template"] = {
			...old,
			name: input.name ?? old.name,
			type: input.type ?? old.type,
			description: input.description ?? old.description,
			priority: input.priority ?? old.priority,
			updatedAt: Date.now(),
		};
		try {
			await sql.begin(async (tx) => {
				const written = await tx`
					UPDATE issue_template SET
						name = ${next.name},
						type = ${next.type},
						description = ${next.description},
						priority = ${next.priority},
						updatedAt = ${next.updatedAt}
					WHERE id = ${old.id}
					RETURNING id
				`;
				if (written.length === 0) throw new ORPCError("NOT_FOUND");
				if (input.labelIds) await writeLabels(tx, old, input.labelIds);
			});
		} catch (error) {
			if (isDuplicateName(error)) throw duplicateName();
			throw error;
		}
		return templateById(old.id);
	});

export const deleteIssueTemplate = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const old = await requireManageableTemplate(context.headers, input.id);
		await sql`DELETE FROM issue_template WHERE id = ${old.id}`;
		return { id: old.id };
	});
