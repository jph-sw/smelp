import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import { SQL, type TransactionSQL } from "bun";
import * as v from "valibot";
import { ensureCustomField } from "./custom-field-define";
import {
	type CustomFieldValuesInput,
	writeCustomFieldValues,
} from "./custom-field-values";
import { IMPORT_FIELD_TYPES } from "./import-custom-fields";
import {
	type Plan,
	type PlanContext,
	type ProjectWrite,
	STATE_TARGETS,
} from "./import-plan";

// The database half of every importer: reads what a plan needs to know about the
// workspace, and writes a plan in one transaction. The importers differ only in how
// they read their source and build the plan (import-plan.ts).

const sql = new DB().sqlite;

// Importing is a bulk change to the whole workspace, so it needs the same right as
// managing the workspace itself: admins only.
export const IMPORT_PERMISSION = "space:update";

/** The importer's choices every importer takes, as procedure input. */
export const MappingEntries = {
	projects: v.optional(
		v.record(
			v.pipe(v.string(), v.maxLength(300)),
			v.object({
				include: v.optional(v.boolean()),
				id: v.optional(v.pipe(v.string(), v.maxLength(20))),
				name: v.optional(v.pipe(v.string(), v.maxLength(200))),
				access: v.optional(v.picklist(["public", "private"])),
			}),
		),
	),
	statuses: v.optional(
		v.record(v.pipe(v.string(), v.maxLength(300)), v.picklist(STATE_TARGETS)),
	),
	users: v.optional(
		v.record(
			v.pipe(v.string(), v.maxLength(300)),
			v.nullable(v.pipe(v.string(), v.maxLength(100))),
		),
	),
	customFields: v.optional(
		v.record(
			v.pipe(v.string(), v.maxLength(300)),
			v.picklist([...IMPORT_FIELD_TYPES, "skip"]),
		),
	),
	// Dates stay loose here, so a bad one comes back as a dry-run error.
	sprints: v.optional(
		v.record(
			v.pipe(v.string(), v.maxLength(64)),
			v.object({
				startDate: v.pipe(v.string(), v.maxLength(10)),
				endDate: v.pipe(v.string(), v.maxLength(10)),
			}),
		),
	),
};

type Reader = (
	strings: TemplateStringsArray,
	...values: unknown[]
) => PromiseLike<unknown>;

// Reads what the plan needs to know about the workspace. Run inside the import's
// transaction, so what was checked is what is written.
async function loadContext(
	read: Reader,
	workspace: tables["workspace"],
	importerId: string,
	source: string,
): Promise<PlanContext> {
	const taken = (await read`SELECT id FROM auth_space`) as { id: string }[];
	const imported = (await read`
		SELECT sourceKey FROM import_record
		WHERE workspaceId = ${workspace.id} AND source = ${source}
	`) as { sourceKey: string }[];
	const members = (await read`
		SELECT auth_user.id, auth_user.displayName, auth_user.fullName, auth_user.email
		FROM auth_space_member
		JOIN auth_user ON auth_user.id = auth_space_member.userId
		WHERE auth_space_member.spaceId = ${workspace.spaceId}
			AND auth_space_member.role IN ('member', 'admin')
		ORDER BY auth_user.displayName
	`) as {
		id: string;
		displayName: string;
		fullName: string;
		email: string;
	}[];
	return {
		importerId,
		workspaceId: workspace.id,
		takenIds: new Set(taken.map((row) => row.id)),
		importedKeys: new Set(imported.map((row) => row.sourceKey)),
		candidates: members,
		now: Date.now(),
	};
}

/** The dry run against the database as it is now. Nothing is saved. */
export async function previewPlan(
	workspace: tables["workspace"],
	importerId: string,
	source: string,
	build: (ctx: PlanContext) => Plan,
) {
	return build(await loadContext(sql, workspace, importerId, source)).dryRun;
}

// SQLite allows 32766 variables per statement; chunks stay well under it.
function* chunks<T>(rows: T[], size: number) {
	for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

// Creates the project's fields (reusing one of the same name and type) and writes
// each item's values through the same checks as an edit. Members are in by now,
// so person values pass the membership check.
async function writeCustomFields(tx: TransactionSQL, write: ProjectWrite) {
	const fields = new Map<
		string,
		{ id: string; type: string; optionIds: Map<string, string> }
	>();
	for (const planned of write.customFields) {
		const { field, optionIds } = await ensureCustomField(
			tx,
			write.project.name,
			{ projectId: write.project.id, ...planned },
		);
		fields.set(planned.id, { id: field.id, type: field.type, optionIds });
	}
	for (const { issueId, values } of write.customFieldValues) {
		const input: CustomFieldValuesInput = {};
		for (const [plannedId, value] of Object.entries(values)) {
			const field = fields.get(plannedId);
			if (!field) continue;
			const option = (id: string) => field.optionIds.get(id) ?? id;
			input[field.id] =
				field.type === "multi_select" && Array.isArray(value)
					? value.map(option)
					: field.type === "select" && typeof value === "string"
						? option(value)
						: value;
		}
		await writeCustomFieldValues(
			tx,
			{ id: issueId, projectId: write.project.id },
			write.project.spaceId,
			input,
		);
	}
}

// Creates everything, or nothing: the checks run again against the live database
// inside the same transaction as the writes, so a project id taken in the meantime,
// or a member who just left, fails the whole import with nothing left behind.
export async function applyPlan(
	workspace: tables["workspace"],
	importerId: string,
	source: { source: string; name: string },
	build: (ctx: PlanContext) => Plan,
) {
	let plan: Plan;
	try {
		plan = await sql.begin(async (tx) => {
			const ctx = await loadContext(tx, workspace, importerId, source.source);
			const plan = build(ctx);
			if (plan.dryRun.errors.length > 0) {
				throw new ORPCError("BAD_REQUEST", {
					message: plan.dryRun.errors.slice(0, 3).join(" "),
				});
			}

			for (const write of plan.projects) {
				await tx`INSERT INTO auth_space ${tx(write.space)}`;
				for (const rows of chunks(write.members, 1000)) {
					await tx`INSERT INTO auth_space_member ${tx(rows)}`;
				}
				await tx`INSERT INTO project ${tx(write.project)}`;
				await tx`INSERT INTO project_counter ${tx(write.counter)}`;
				await tx`INSERT INTO state ${tx(write.states)}`;
				await tx`INSERT INTO resolution ${tx(write.resolutions)}`;
				await tx`INSERT INTO issue_type ${tx(write.issueTypes)}`;
				for (const rows of chunks(write.cycles, 400)) {
					await tx`INSERT INTO cycle ${tx(rows)}`;
				}
				for (const rows of chunks(write.modules, 400)) {
					await tx`INSERT INTO module ${tx(rows)}`;
				}
				await tx`INSERT INTO import_record ${tx(write.record)}`;
				// A sub-item can come before its parent in the export, and so land in
				// an earlier chunk. Checked at commit instead, when both are in.
				await tx`PRAGMA defer_foreign_keys = ON`;
				for (const rows of chunks(write.issues, 200)) {
					await tx`INSERT INTO issue ${tx(rows)}`;
				}
				for (const rows of chunks(write.comments, 400)) {
					await tx`INSERT INTO comment ${tx(rows)}`;
				}
				for (const rows of chunks(write.webLinks, 400)) {
					await tx`INSERT INTO issue_link ${tx(rows)}`;
				}
				for (const rows of chunks(write.labels, 400)) {
					await tx`INSERT INTO label ${tx(rows)}`;
				}
				for (const rows of chunks(write.issueLabels, 1000)) {
					await tx`INSERT INTO issue_label ${tx(rows)}`;
				}
				for (const rows of chunks(write.releases, 400)) {
					await tx`INSERT INTO release ${tx(rows)}`;
				}
				for (const rows of chunks(write.issueReleases, 1000)) {
					await tx`INSERT INTO issue_release ${tx(rows)}`;
				}
				await writeCustomFields(tx, write);
				// Everyone on an item watches it: its author, its assignee and its commenters.
				const watchers = new Map<string, Set<string>>();
				for (const issue of write.issues) {
					watchers.set(
						issue.id,
						new Set(
							[issue.createdBy, issue.assignee].filter(
								(id): id is string => id !== null,
							),
						),
					);
				}
				for (const comment of write.comments) {
					if (comment.authorId === null) continue;
					watchers.get(comment.issueId)?.add(comment.authorId);
				}
				const now = Date.now();
				const watcherRows = [...watchers].flatMap(([issueId, userIds]) =>
					[...userIds].map((userId) => ({ issueId, userId, createdAt: now })),
				);
				for (const rows of chunks(watcherRows, 1000)) {
					await tx`INSERT OR IGNORE INTO issue_watcher ${tx(rows)}`;
				}
			}
			for (const rows of chunks(plan.relations, 500)) {
				await tx`INSERT INTO issue_relation ${tx(rows)}`;
			}
			return plan;
		});
	} catch (e) {
		// Someone else got there first (the same id, or the same source project).
		if (
			e instanceof SQL.SQLiteError &&
			(e.code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
				e.code === "SQLITE_CONSTRAINT_UNIQUE")
		) {
			throw new ORPCError("CONFLICT", {
				message: `Something in this import already exists: a project id, or an earlier import of one of these ${source.name} projects. Check the preview again.`,
			});
		}
		throw e;
	}

	// One entry per project, however many work items came with it, so an import
	// doesn't bury the feed. Member and item events are not logged on purpose:
	// nobody is notified about thousands of imported items either.
	for (const write of plan.projects) {
		eventBus.emit({
			type: "project.created",
			workspaceId: workspace.id,
			entityId: write.project.id,
			actorId: importerId,
			payload: {
				projectId: write.project.id,
				name: write.project.name,
				source: source.source,
				itemCount: write.issues.length,
			},
		});
	}

	return {
		projects: plan.dryRun.projects
			.filter((project) => project.include)
			.map((project) => ({
				id: project.id,
				name: project.name,
				workItems: project.workItems,
			})),
		totals: plan.dryRun.totals,
		warnings: plan.dryRun.warnings,
	};
}
