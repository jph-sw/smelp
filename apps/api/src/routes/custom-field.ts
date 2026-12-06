import { ORPCError } from "@orpc/server";
import {
	type CustomFieldOption,
	type CustomFieldType,
	DB,
	DEFAULTS,
	type tables,
} from "@smelp/db";
import { SQL, type TransactionSQL } from "bun";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { base } from "../orpc";

const sql = new DB().sqlite;

const MAX_FIELDS_PER_PROJECT = 50;
const MAX_OPTIONS_PER_FIELD = 100;

const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64));
const OptionName = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1),
	v.maxLength(64),
);
const FieldType = v.picklist(DEFAULTS.CUSTOM_FIELD_TYPES);
// An empty id would be stored as-is and skip the checks that guard real ones.
const NonEmpty = v.pipe(v.string(), v.minLength(1));

/**
 * A field as the API gives it: its options parsed, how many live items have a
 * value for it, and for selects how many live items picked each option.
 */
export type CustomField = Omit<tables["custom_field"], "options"> & {
	options: CustomFieldOption[];
	valueCount: number;
	/** Option id to the number of live items that picked it; {} unless a select. */
	optionCounts: Record<string, number>;
};

type Counts = {
	values: Map<string, number>;
	options: Map<string, Record<string, number>>;
};

const isSelect = (type: CustomFieldType) =>
	type === "select" || type === "multi_select";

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

async function requireManageableField(headers: Headers, fieldId: string) {
	const found = (
		await sql`SELECT * FROM custom_field WHERE id = ${fieldId}`
	)[0] as tables["custom_field"] | undefined;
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
		message: "A field with this name already exists in the project",
	});

function checkOptions(
	type: CustomFieldType,
	options: { name: string }[],
): void {
	if (!isSelect(type) && options.length > 0) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Only select and multi select fields have options",
		});
	}
	const names = new Set(options.map((option) => option.name.toLowerCase()));
	if (names.size !== options.length) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Each option needs a different name",
		});
	}
}

const parseOptions = (field: tables["custom_field"]) =>
	JSON.parse(field.options) as CustomFieldOption[];

// Items in the trash don't count: deleting a field from settings shouldn't warn
// about values nobody can see.
async function valueCounts(projectId: string): Promise<Counts> {
	const rows = (await sql`
		SELECT custom_field_value.fieldId, COUNT(*) AS count
		FROM custom_field_value
		JOIN custom_field ON custom_field.id = custom_field_value.fieldId
		JOIN issue ON issue.id = custom_field_value.issueId
		WHERE custom_field.projectId = ${projectId} AND issue.deletedAt IS NULL
		GROUP BY custom_field_value.fieldId
	`) as { fieldId: string; count: number }[];
	// json_each gives a select's single id as one row and a multi select's ids
	// as one row each.
	const picks = (await sql`
		SELECT custom_field_value.fieldId, picked.value AS optionId, COUNT(*) AS count
		FROM custom_field_value
		JOIN custom_field ON custom_field.id = custom_field_value.fieldId
		JOIN issue ON issue.id = custom_field_value.issueId
		JOIN json_each(custom_field_value.value) AS picked
		WHERE custom_field.projectId = ${projectId}
			AND custom_field.type IN ('select', 'multi_select')
			AND issue.deletedAt IS NULL
		GROUP BY custom_field_value.fieldId, picked.value
	`) as { fieldId: string; optionId: string; count: number }[];
	const options = new Map<string, Record<string, number>>();
	for (const pick of picks) {
		const counts = options.get(pick.fieldId) ?? {};
		counts[pick.optionId] = pick.count;
		options.set(pick.fieldId, counts);
	}
	return {
		values: new Map(rows.map((row) => [row.fieldId, row.count])),
		options,
	};
}

const noCounts = (): Counts => ({ values: new Map(), options: new Map() });

const toApi = (field: tables["custom_field"], counts: Counts): CustomField => ({
	...field,
	options: parseOptions(field),
	valueCount: counts.values.get(field.id) ?? 0,
	optionCounts: counts.options.get(field.id) ?? {},
});

// Takes the removed options out of the field's values, so no value points at a
// choice that no longer exists. A multi select value left with no choices goes.
async function dropOptionValues(
	tx: TransactionSQL,
	field: tables["custom_field"],
	removed: string[],
) {
	if (removed.length === 0) return;
	if (field.type === "select") {
		await tx`
			DELETE FROM custom_field_value
			WHERE fieldId = ${field.id} AND json_extract(value, '$') IN ${tx(removed)}
		`;
		return;
	}
	const gone = new Set(removed);
	const rows = (await tx`
		SELECT issueId, value FROM custom_field_value WHERE fieldId = ${field.id}
	`) as Pick<tables["custom_field_value"], "issueId" | "value">[];
	for (const row of rows) {
		const picked = JSON.parse(row.value) as string[];
		const kept = picked.filter((id) => !gone.has(id));
		if (kept.length === picked.length) continue;
		if (kept.length === 0) {
			await tx`
				DELETE FROM custom_field_value
				WHERE fieldId = ${field.id} AND issueId = ${row.issueId}
			`;
		} else {
			await tx`
				UPDATE custom_field_value
				SET value = ${JSON.stringify(kept)}, updatedAt = ${Date.now()}
				WHERE fieldId = ${field.id} AND issueId = ${row.issueId}
			`;
		}
	}
}

export const findCustomFields = base
	.input(v.object({ projectId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireReadableProject(context.headers, input.projectId);
		const fields = (await sql`
			SELECT * FROM custom_field
			WHERE projectId = ${input.projectId}
			ORDER BY position, id
		`) as tables["custom_field"][];
		const counts = await valueCounts(input.projectId);
		return fields.map((field) => toApi(field, counts));
	});

export const createCustomField = base
	.input(
		v.object({
			projectId: NonEmpty,
			name: Name,
			type: FieldType,
			options: v.optional(
				v.pipe(v.array(OptionName), v.maxLength(MAX_OPTIONS_PER_FIELD)),
				[],
			),
		}),
	)
	.handler(async ({ input, context }) => {
		const { project } = await requireManageableProject(
			context.headers,
			input.projectId,
		);
		const options: CustomFieldOption[] = input.options.map((name) => ({
			id: crypto.randomUUID(),
			name,
		}));
		checkOptions(input.type, options);

		// Under the write lock, so a field another process adds at the same time
		// can't take the same position or pass the limit.
		try {
			return await sql.begin("IMMEDIATE", async (tx) => {
				const { count, next } = (
					await tx`
						SELECT COUNT(*) AS count, COALESCE(MAX(position), -1) + 1 AS next
						FROM custom_field WHERE projectId = ${project.id}
					`
				)[0] as { count: number; next: number };
				if (count >= MAX_FIELDS_PER_PROJECT) {
					throw new ORPCError("BAD_REQUEST", {
						message: `A project can have up to ${MAX_FIELDS_PER_PROJECT} fields`,
					});
				}
				const now = Date.now();
				const field: tables["custom_field"] = {
					id: crypto.randomUUID(),
					projectId: project.id,
					name: input.name,
					type: input.type,
					options: JSON.stringify(options),
					position: next,
					createdAt: now,
					updatedAt: now,
				};
				await tx`INSERT INTO custom_field ${tx(field)}`;
				return toApi(field, noCounts());
			});
		} catch (error) {
			if (isDuplicateName(error)) throw duplicateName();
			throw error;
		}
	});

// Renames a field or replaces its options. An option sent with its id keeps that
// id, so values that picked it stay; one sent without an id is new; one left out
// is removed, and comes off every value that picked it. The type never changes.
export const updateCustomField = base
	.input(
		v.object({
			id: NonEmpty,
			name: v.optional(Name),
			options: v.optional(
				v.pipe(
					v.array(v.object({ id: v.optional(NonEmpty), name: OptionName })),
					v.maxLength(MAX_OPTIONS_PER_FIELD),
				),
			),
		}),
	)
	.handler(async ({ input, context }) => {
		const found = await requireManageableField(context.headers, input.id);

		let field: tables["custom_field"];
		try {
			field = await sql.begin("IMMEDIATE", async (tx) => {
				const old = (
					await tx`SELECT * FROM custom_field WHERE id = ${found.id}`
				)[0] as tables["custom_field"] | undefined;
				if (!old) throw new ORPCError("NOT_FOUND");
				const oldOptions = parseOptions(old);

				let options = oldOptions;
				if (input.options) {
					checkOptions(old.type, input.options);
					const known = new Set(oldOptions.map((option) => option.id));
					const sent = input.options.flatMap((option) =>
						option.id ? [option.id] : [],
					);
					if (
						sent.some((id) => !known.has(id)) ||
						new Set(sent).size !== sent.length
					) {
						throw new ORPCError("BAD_REQUEST", {
							message: "Options must be the field's own, each listed once",
						});
					}
					options = input.options.map((option) => ({
						id: option.id ?? crypto.randomUUID(),
						name: option.name,
					}));
				}

				const next: tables["custom_field"] = {
					...old,
					name: input.name ?? old.name,
					options: JSON.stringify(options),
				};
				if (next.name === old.name && next.options === old.options) {
					return old;
				}
				next.updatedAt = Date.now();

				const kept = new Set(options.map((option) => option.id));
				await dropOptionValues(
					tx,
					old,
					oldOptions.filter((option) => !kept.has(option.id)).map((o) => o.id),
				);
				await tx`
					UPDATE custom_field
					SET name = ${next.name}, options = ${next.options}, updatedAt = ${next.updatedAt}
					WHERE id = ${old.id}
				`;
				return next;
			});
		} catch (error) {
			if (isDuplicateName(error)) throw duplicateName();
			throw error;
		}
		return toApi(field, await valueCounts(field.projectId));
	});

export const reorderCustomFields = base
	.input(v.object({ projectId: NonEmpty, fieldIds: v.array(NonEmpty) }))
	.handler(async ({ input, context }) => {
		await requireManageableProject(context.headers, input.projectId);

		// The list is checked under the write lock, so a field another process adds
		// or deletes meanwhile can't be left out of the new order.
		await sql.begin("IMMEDIATE", async (tx) => {
			const existing = (await tx`
				SELECT id FROM custom_field WHERE projectId = ${input.projectId}
				ORDER BY position, id
			`) as { id: string }[];
			const sameFields =
				existing.length === input.fieldIds.length &&
				new Set(input.fieldIds).size === existing.length &&
				existing.every((field) => input.fieldIds.includes(field.id));
			if (!sameFields) {
				throw new ORPCError("BAD_REQUEST", {
					message: "The order must list every field in the project once",
				});
			}
			for (const [position, id] of input.fieldIds.entries()) {
				await tx`UPDATE custom_field SET position = ${position} WHERE id = ${id}`;
			}
		});
		return { success: true };
	});

// Deleting a field deletes every value items had for it, through the cascade.
export const deleteCustomField = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const field = await requireManageableField(context.headers, input.id);
		const deleted =
			await sql`DELETE FROM custom_field WHERE id = ${field.id} RETURNING id`;
		if (deleted.length === 0) throw new ORPCError("NOT_FOUND");
		return { id: field.id };
	});
