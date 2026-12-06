import { ORPCError } from "@orpc/server";
import type { CustomFieldOption, CustomFieldType, tables } from "@smelp/db";
import type { TransactionSQL } from "bun";
import {
	type ParsedCustomField,
	parseCustomField,
} from "./custom-field-values";

// Adding a field to a project, shared by the Fields settings page and imports.

export const MAX_FIELDS_PER_PROJECT = 50;
export const MAX_OPTIONS_PER_FIELD = 100;

const fieldTypeLabel = (type: CustomFieldType) => type.replace("_", " ");

/**
 * Adds a field at the end of the project's list. Run it under the write lock, so a
 * field another process adds at the same time can't take the same position or pass
 * the limit. A name the project already has fails on custom_field_project_name.
 */
export async function insertCustomField(
	tx: TransactionSQL,
	input: {
		projectId: string;
		name: string;
		type: CustomFieldType;
		options: CustomFieldOption[];
	},
): Promise<tables["custom_field"]> {
	const { count, next } = (
		await tx`
			SELECT COUNT(*) AS count, COALESCE(MAX(position), -1) + 1 AS next
			FROM custom_field WHERE projectId = ${input.projectId}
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
		projectId: input.projectId,
		name: input.name,
		type: input.type,
		options: JSON.stringify(input.options),
		position: next,
		createdAt: now,
		updatedAt: now,
	};
	await tx`INSERT INTO custom_field ${tx(field)}`;
	return field;
}

/**
 * The project's field with this name (ignoring case) when its type matches,
 * with any options it lacks added by name; otherwise a new field. A field of
 * the same name and another type is a clash, refused with CONFLICT. Returns the
 * field and, for each wanted option id, the id it has in the field.
 */
export async function ensureCustomField(
	tx: TransactionSQL,
	projectName: string,
	wanted: {
		projectId: string;
		name: string;
		type: CustomFieldType;
		options: CustomFieldOption[];
	},
): Promise<{ field: ParsedCustomField; optionIds: Map<string, string> }> {
	const found = (
		await tx`
			SELECT * FROM custom_field
			WHERE projectId = ${wanted.projectId} AND lower(name) = ${wanted.name.toLowerCase()}
		`
	)[0] as tables["custom_field"] | undefined;
	if (!found) {
		const field = parseCustomField(await insertCustomField(tx, wanted));
		return {
			field,
			optionIds: new Map(field.options.map((option) => [option.id, option.id])),
		};
	}
	if (found.type !== wanted.type) {
		throw new ORPCError("CONFLICT", {
			message: `${projectName} already has a field "${found.name}" of type ${fieldTypeLabel(found.type)}, so it can't be a ${fieldTypeLabel(wanted.type)} field. Choose that type or skip the column.`,
		});
	}
	const field = parseCustomField(found);
	const byName = new Map(
		field.options.map((option) => [option.name.toLowerCase(), option.id]),
	);
	const optionIds = new Map<string, string>();
	const added: CustomFieldOption[] = [];
	for (const option of wanted.options) {
		const key = option.name.toLowerCase();
		let id = byName.get(key);
		if (!id) {
			id = crypto.randomUUID();
			byName.set(key, id);
			added.push({ id, name: option.name });
		}
		optionIds.set(option.id, id);
	}
	if (added.length > 0) {
		field.options = [...field.options, ...added];
		if (field.options.length > MAX_OPTIONS_PER_FIELD) {
			throw new ORPCError("BAD_REQUEST", {
				message: `${field.name}: a field holds at most ${MAX_OPTIONS_PER_FIELD} options`,
			});
		}
		field.updatedAt = Date.now();
		await tx`
			UPDATE custom_field
			SET options = ${JSON.stringify(field.options)}, updatedAt = ${field.updatedAt}
			WHERE id = ${field.id}
		`;
	}
	return { field, optionIds };
}
