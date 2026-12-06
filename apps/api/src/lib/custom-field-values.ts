import { ORPCError } from "@orpc/server";
import {
	type CustomFieldOption,
	type CustomFieldValue,
	DB,
	type tables,
} from "@smelp/db";
import { eventBus } from "@smelp/events";
import type { TransactionSQL } from "bun";
import * as v from "valibot";
import { Day } from "./day";
import { displayNameOf } from "./names";

export type { CustomFieldValue };

const sql = new DB().sqlite;
type Sql = typeof sql | TransactionSQL;

/** Values by field id. A field with no value is left out. */
export type CustomFieldValues = Record<string, CustomFieldValue>;

export const MAX_TEXT_LENGTH = 1000;
export const MAX_URL_LENGTH = 2000;

/** What an issue procedure takes: values by field id, null clearing one. */
export const CustomFieldValuesInput = v.record(
	v.pipe(v.string(), v.minLength(1)),
	v.nullable(
		v.union([
			v.string(),
			v.pipe(v.number(), v.finite()),
			v.boolean(),
			v.array(v.string()),
		]),
	),
);
export type CustomFieldValuesInput = v.InferOutput<
	typeof CustomFieldValuesInput
>;

/** A field with its options parsed. */
export type ParsedCustomField = Omit<tables["custom_field"], "options"> & {
	options: CustomFieldOption[];
};

export const parseCustomField = (
	field: tables["custom_field"],
): ParsedCustomField => ({
	...field,
	options: JSON.parse(field.options) as CustomFieldOption[],
});

/** A project's fields in their list order. */
export async function customFieldsOfProject(
	projectId: string,
	db: Sql = sql,
): Promise<ParsedCustomField[]> {
	const rows = (await db`
		SELECT * FROM custom_field WHERE projectId = ${projectId}
		ORDER BY position, id
	`) as tables["custom_field"][];
	return rows.map(parseCustomField);
}

/** Each item's values by field id. Items with no values get an empty object. */
export async function customFieldValuesOfIssues(
	issueIds: string[],
	db: Sql = sql,
): Promise<Map<string, CustomFieldValues>> {
	const result = new Map<string, CustomFieldValues>(
		issueIds.map((id) => [id, {}]),
	);
	if (issueIds.length === 0) return result;
	const rows = (await db`
		SELECT issueId, fieldId, value FROM custom_field_value
		WHERE issueId IN ${db(issueIds)}
	`) as Pick<tables["custom_field_value"], "issueId" | "fieldId" | "value">[];
	for (const row of rows) {
		const values = result.get(row.issueId);
		if (values) values[row.fieldId] = JSON.parse(row.value);
	}
	return result;
}

export async function customFieldValuesOf(
	issueId: string,
	db: Sql = sql,
): Promise<CustomFieldValues> {
	return (await customFieldValuesOfIssues([issueId], db)).get(issueId) ?? {};
}

const invalid = (field: ParsedCustomField, message: string) =>
	new ORPCError("BAD_REQUEST", { message: `${field.name}: ${message}` });

/**
 * Checks a value against its field and gives it in the stored form, or null
 * when it means no value (an empty string or an empty multi select). Person
 * values must be members of the project (`spaceId` is the project's space).
 */
export async function normalizeCustomFieldValue(
	field: ParsedCustomField,
	value: unknown,
	spaceId: string,
	db: Sql = sql,
): Promise<CustomFieldValue | null> {
	if (value === null || value === undefined) return null;
	switch (field.type) {
		case "text": {
			if (typeof value !== "string") throw invalid(field, "expected text");
			const text = value.trim();
			if (text.length > MAX_TEXT_LENGTH) {
				throw invalid(field, `use at most ${MAX_TEXT_LENGTH} characters`);
			}
			return text === "" ? null : text;
		}
		case "url": {
			if (typeof value !== "string") throw invalid(field, "expected a URL");
			const text = value.trim();
			if (text === "") return null;
			let url: URL;
			try {
				url = new URL(text);
			} catch {
				throw invalid(field, "use a URL like https://example.com");
			}
			if (url.protocol !== "http:" && url.protocol !== "https:") {
				throw invalid(field, "use an http or https URL");
			}
			if (text.length > MAX_URL_LENGTH) {
				throw invalid(field, `use at most ${MAX_URL_LENGTH} characters`);
			}
			return text;
		}
		case "date": {
			const day = v.safeParse(Day, value);
			if (!day.success) {
				throw invalid(field, day.issues[0]?.message ?? "expected a date");
			}
			return day.output;
		}
		case "number":
			if (typeof value !== "number" || !Number.isFinite(value)) {
				throw invalid(field, "expected a number");
			}
			return value;
		case "checkbox":
			if (typeof value !== "boolean")
				throw invalid(field, "expected true or false");
			return value;
		case "select": {
			if (typeof value !== "string")
				throw invalid(field, "expected an option id");
			if (value === "") return null;
			if (!field.options.some((option) => option.id === value)) {
				throw invalid(field, "that isn't one of the field's options");
			}
			return value;
		}
		case "multi_select": {
			if (
				!Array.isArray(value) ||
				value.some((item) => typeof item !== "string")
			) {
				throw invalid(field, "expected a list of option ids");
			}
			const picked = new Set(value as string[]);
			if (![...picked].every((id) => field.options.some((o) => o.id === id))) {
				throw invalid(field, "that isn't one of the field's options");
			}
			// Kept in the field's option order, so the same choices always compare equal.
			const ordered = field.options
				.filter((option) => picked.has(option.id))
				.map((option) => option.id);
			return ordered.length === 0 ? null : ordered;
		}
		case "person": {
			if (typeof value !== "string") throw invalid(field, "expected a user id");
			if (value === "") return null;
			const member = (
				await db`SELECT userId FROM auth_space_member WHERE spaceId = ${spaceId} AND userId = ${value}`
			)[0];
			if (!member) throw invalid(field, "pick a member of the project");
			return value;
		}
	}
}

/** One field's value before and after a write. */
export type CustomFieldChange = {
	field: ParsedCustomField;
	oldValue: CustomFieldValue | null;
	newValue: CustomFieldValue | null;
};

const sameValue = (a: CustomFieldValue | null, b: CustomFieldValue | null) =>
	JSON.stringify(a) === JSON.stringify(b);

/**
 * Validates `input` against the project's fields and writes what changed, in the
 * caller's transaction. Unknown field ids (or fields of another project) are
 * refused. Returns only the fields whose value really changed.
 */
export async function writeCustomFieldValues(
	tx: TransactionSQL,
	issue: Pick<tables["issue"], "id" | "projectId">,
	spaceId: string,
	input: CustomFieldValuesInput,
): Promise<CustomFieldChange[]> {
	const ids = Object.keys(input);
	if (ids.length === 0) return [];
	const fields = new Map(
		(await customFieldsOfProject(issue.projectId, tx)).map((field) => [
			field.id,
			field,
		]),
	);
	const current = await customFieldValuesOf(issue.id, tx);
	const changes: CustomFieldChange[] = [];
	for (const id of ids) {
		const field = fields.get(id);
		if (!field) {
			throw new ORPCError("BAD_REQUEST", {
				message: "This field doesn't belong to the work item's project",
			});
		}
		const newValue = await normalizeCustomFieldValue(
			field,
			input[id],
			spaceId,
			tx,
		);
		const oldValue = current[id] ?? null;
		if (sameValue(oldValue, newValue)) continue;
		if (newValue === null) {
			await tx`
				DELETE FROM custom_field_value WHERE fieldId = ${id} AND issueId = ${issue.id}
			`;
		} else {
			const row: tables["custom_field_value"] = {
				fieldId: id,
				issueId: issue.id,
				value: JSON.stringify(newValue),
				updatedAt: Date.now(),
			};
			await tx`
				INSERT INTO custom_field_value ${tx(row)}
				ON CONFLICT (fieldId, issueId) DO UPDATE SET
					value = excluded.value, updatedAt = excluded.updatedAt
			`;
		}
		changes.push({ field, oldValue, newValue });
	}
	return changes;
}

/** Copies every value of one item to another in the same project (duplicating). */
export async function copyCustomFieldValues(
	tx: TransactionSQL,
	fromIssueId: string,
	toIssueId: string,
): Promise<void> {
	await tx`
		INSERT INTO custom_field_value (fieldId, issueId, value, updatedAt)
		SELECT fieldId, ${toIssueId}, value, ${Date.now()}
		FROM custom_field_value WHERE issueId = ${fromIssueId}
	`;
}

/**
 * Carries an item's values over to its new row in another project. A value
 * stays when the target has a field with the same name (ignoring case) and
 * type. Select options are matched by name, and a choice the target lacks is
 * left out. Person values stay only for members of the target project.
 * Returns what was kept and what was dropped, with the old field and value.
 */
export async function remapCustomFieldValues(
	tx: TransactionSQL,
	fromIssueId: string,
	toIssueId: string,
	sourceProjectId: string,
	target: Pick<tables["project"], "id" | "spaceId">,
): Promise<{ kept: CustomFieldChange[]; dropped: CustomFieldChange[] }> {
	const values = await customFieldValuesOf(fromIssueId, tx);
	const kept: CustomFieldChange[] = [];
	const dropped: CustomFieldChange[] = [];
	if (Object.keys(values).length === 0) return { kept, dropped };

	const source = await customFieldsOfProject(sourceProjectId, tx);
	const theirs = new Map(
		(await customFieldsOfProject(target.id, tx)).map((field) => [
			`${field.type}:${field.name.toLowerCase()}`,
			field,
		]),
	);
	for (const field of source) {
		const value = values[field.id];
		if (value === undefined) continue;
		const match = theirs.get(`${field.type}:${field.name.toLowerCase()}`);
		let mapped: CustomFieldValue | null = match ? value : null;
		if (match && (field.type === "select" || field.type === "multi_select")) {
			const byName = new Map(
				match.options.map((option) => [option.name.toLowerCase(), option.id]),
			);
			const optionIds = (Array.isArray(value) ? value : [value]) as string[];
			const ids = optionIds.flatMap((id) => {
				const name = field.options.find((option) => option.id === id)?.name;
				const theirsId = name && byName.get(name.toLowerCase());
				return theirsId ? [theirsId] : [];
			});
			mapped =
				field.type === "select"
					? (ids[0] ?? null)
					: ids.length > 0
						? match.options
								.filter((option) => ids.includes(option.id))
								.map((option) => option.id)
						: null;
		}
		if (match && field.type === "person" && typeof value === "string") {
			const member = (
				await tx`SELECT userId FROM auth_space_member WHERE spaceId = ${target.spaceId} AND userId = ${value}`
			)[0];
			if (!member) mapped = null;
		}
		if (match && mapped !== null) {
			await tx`
				INSERT INTO custom_field_value (fieldId, issueId, value, updatedAt)
				VALUES (${match.id}, ${toIssueId}, ${JSON.stringify(mapped)}, ${Date.now()})
			`;
			kept.push({ field: match, oldValue: value, newValue: mapped });
		} else {
			dropped.push({ field, oldValue: value, newValue: null });
		}
	}
	return { kept, dropped };
}

/**
 * A value as words, for the timeline: option names for selects, the person's
 * name, "Yes" or "No" for a checkbox, and the stored text otherwise.
 */
export async function customFieldValueText(
	field: ParsedCustomField,
	value: CustomFieldValue | null,
): Promise<string | null> {
	if (value === null) return null;
	switch (field.type) {
		case "select":
			return (
				field.options.find((option) => option.id === value)?.name ??
				"a removed option"
			);
		case "multi_select":
			return (value as string[])
				.map(
					(id) =>
						field.options.find((option) => option.id === id)?.name ??
						"a removed option",
				)
				.join(", ");
		case "person":
			return (await displayNameOf(value as string)) ?? "a former member";
		case "checkbox":
			return value ? "Yes" : "No";
		default:
			return String(value);
	}
}

/**
 * Logs each change as an `issue.custom_field_changed` event. `reason` is set
 * when the change wasn't an edit of the field: "moved" for a value a move to
 * another project dropped.
 */
export async function emitCustomFieldChanges(
	issue: Pick<tables["issue"], "id" | "workspaceId" | "projectId" | "title">,
	actorId: string,
	changes: CustomFieldChange[],
	reason?: "moved",
): Promise<void> {
	for (const change of changes) {
		eventBus.emit({
			type: "issue.custom_field_changed",
			entityId: issue.id,
			workspaceId: issue.workspaceId,
			actorId,
			payload: {
				projectId: issue.projectId,
				title: issue.title,
				field: "custom_field",
				fieldId: change.field.id,
				fieldName: change.field.name,
				fieldType: change.field.type,
				oldValue: await customFieldValueText(change.field, change.oldValue),
				newValue: await customFieldValueText(change.field, change.newValue),
				oldRaw: change.oldValue,
				newRaw: change.newValue,
				...(reason ? { reason } : {}),
			},
		});
	}
}

/**
 * A value as people read it: an option's name for a select, option names for
 * a multi select, the person's display name, and the stored value otherwise.
 */
export type ReadableCustomFieldValue = string | number | boolean | string[];

/** Every field of a project by name, null where an item has no value. */
export type ReadableCustomFields = Record<
	string,
	ReadableCustomFieldValue | null
>;

function readableValue(
	field: ParsedCustomField,
	value: CustomFieldValue | undefined,
	names: ReadonlyMap<string, string>,
): ReadableCustomFieldValue | null {
	if (value === undefined) return null;
	const optionName = (id: string) =>
		field.options.find((option) => option.id === id)?.name;
	switch (field.type) {
		case "select":
			return optionName(value as string) ?? null;
		case "multi_select": {
			const picked = (value as string[]).flatMap((id) => optionName(id) ?? []);
			return picked.length === 0 ? null : picked;
		}
		case "person":
			return names.get(value as string) ?? null;
		default:
			return value;
	}
}

/**
 * Reads many items' values as words in one go: the people they name are looked
 * up in one query. Returns a function giving one item's fields by name.
 */
export async function customFieldReader(
	fields: ParsedCustomField[],
	valueSets: Iterable<CustomFieldValues>,
	db: Sql = sql,
): Promise<(values: CustomFieldValues) => ReadableCustomFields> {
	const people = fields.filter((field) => field.type === "person");
	const ids = new Set<string>();
	for (const values of valueSets) {
		for (const field of people) {
			const id = values[field.id];
			if (typeof id === "string") ids.add(id);
		}
	}
	const names = new Map<string, string>();
	if (ids.size > 0) {
		const rows = (await db`
			SELECT id, displayName FROM auth_user WHERE id IN ${db([...ids])}
		`) as Pick<tables["auth_user"], "id" | "displayName">[];
		for (const row of rows) names.set(row.id, row.displayName);
	}
	return (values) =>
		Object.fromEntries(
			fields.map((field) => [
				field.name,
				readableValue(field, values[field.id], names),
			]),
		);
}

/** Each item's fields by name, read as words, for a page of items. */
export async function readableCustomFieldsOfIssues(
	fields: ParsedCustomField[],
	issueIds: string[],
	db: Sql = sql,
): Promise<(issueId: string) => ReadableCustomFields> {
	if (fields.length === 0) return () => ({});
	const values = await customFieldValuesOfIssues(issueIds, db);
	const read = await customFieldReader(fields, values.values(), db);
	return (issueId) => read(values.get(issueId) ?? {});
}
