import { DB, type tables } from "@smelp/db";
import type { SQL } from "bun";
import {
	type ParsedCustomField,
	parseCustomField,
} from "./custom-field-values";
import type { FieldMatch } from "./search-query";

const sql = new DB().sqlite;
type Query = SQL.Query<unknown>;

const CHECKED = ["yes", "true", "checked"];
const UNCHECKED = ["no", "false", "unchecked"];
const WELL_FORMED_DAY = /^\d{4}-\d{2}-\d{2}$/;

function checkboxValue(value: string) {
	const lower = value.toLowerCase();
	if (CHECKED.includes(lower)) return true;
	if (UNCHECKED.includes(lower)) return false;
	return null;
}

const numberValue = (value: string) => {
	const number = Number(value);
	return value.trim() !== "" && Number.isFinite(number) ? number : null;
};

type MatchContext = {
	userId: string | null;
	/** The ids of the workspace's members a name, full name or email names. */
	personIds: (name: string) => Query;
};

// A field with that name in the item's project, aliased `f`.
const fieldNamed = (name: string) =>
	sql`f.projectId = issue.projectId AND lower(f.name) = lower(${name})`;

/**
 * Whether `issue` has the value in the field its project has under that name.
 * Options match by name, people by name, full name, email or "me", a checkbox
 * by yes or no, ignoring case. An unchecked box matches an item that never set
 * it, as on the board.
 */
function fieldMatchCondition(
	{ name, value }: FieldMatch,
	{ userId, personIds }: MatchContext,
): Query {
	const number = numberValue(value);
	const checked = checkboxValue(value);
	const optionIds = sql`
		SELECT json_extract(o.value, '$.id') FROM json_each(f.options) o
		WHERE lower(json_extract(o.value, '$.name')) = lower(${value})`;
	const people =
		value.toLowerCase() === "me" ? sql`SELECT ${userId}` : personIds(value);
	const stored = sql`json_extract(v.value, '$')`;
	const matched = sql`EXISTS (
		SELECT 1 FROM custom_field_value v
		JOIN custom_field f ON f.id = v.fieldId
		WHERE v.issueId = issue.id AND ${fieldNamed(name)}
			AND CASE f.type
				WHEN 'text' THEN lower(${stored}) = lower(${value})
				WHEN 'url' THEN lower(${stored}) = lower(${value})
				WHEN 'date' THEN ${stored} = ${value}
				WHEN 'number' THEN ${number === null ? sql`0` : sql`${stored} = ${number}`}
				WHEN 'checkbox' THEN ${checked === null ? sql`0` : sql`${stored} = ${checked ? 1 : 0}`}
				WHEN 'select' THEN ${stored} IN (${optionIds})
				WHEN 'multi_select' THEN EXISTS (
					SELECT 1 FROM json_each(v.value) picked
					WHERE picked.value IN (${optionIds})
				)
				WHEN 'person' THEN ${stored} IN (${people})
				ELSE 0
			END
	)`;
	if (checked !== false) return matched;
	return sql`(${matched} OR (
		EXISTS (SELECT 1 FROM custom_field f WHERE ${fieldNamed(name)} AND f.type = 'checkbox')
		AND NOT EXISTS (
			SELECT 1 FROM custom_field_value v
			JOIN custom_field f ON f.id = v.fieldId
			WHERE v.issueId = issue.id AND ${fieldNamed(name)} AND f.type = 'checkbox'
		)
	))`;
}

/**
 * One condition per field named: the same field twice matches either value,
 * and different fields all apply.
 */
export function fieldConditions(
	matches: FieldMatch[],
	context: MatchContext,
): Query[] {
	const byField = new Map<string, FieldMatch[]>();
	for (const match of matches) {
		const name = match.name.toLowerCase();
		byField.set(name, [...(byField.get(name) ?? []), match]);
	}
	return [...byField.values()].map(
		(group) =>
			sql`(${group
				.map((match) => fieldMatchCondition(match, context))
				.reduce((all, one) => sql`${all} OR ${one}`)})`,
	);
}

const asToken = (text: string) => (/\s/.test(text) ? `"${text}"` : text);

/**
 * Why a field filter can't match anything the caller can read, or null when it
 * can: no readable project has a field by that name, or none of those fields
 * could hold the value.
 */
export async function fieldMatchError(
	{ name, value }: FieldMatch,
	{
		readable,
		personExists,
	}: {
		/** Which projects the caller can read, on `project`. */
		readable: Query;
		personExists: (name: string) => Promise<boolean>;
	},
): Promise<string | null> {
	const fields = (
		(await sql`
			SELECT custom_field.* FROM custom_field
			JOIN project ON project.id = custom_field.projectId
			WHERE ${readable} AND lower(custom_field.name) = lower(${name})
			ORDER BY custom_field.projectId, custom_field.position, custom_field.id
		`) as tables["custom_field"][]
	).map(parseCustomField);
	const first = fields[0];
	if (!first) return `No project here has a field named “${name}”.`;

	const accepts = async (field: ParsedCustomField) => {
		switch (field.type) {
			case "text":
			case "url":
				return true;
			case "date":
				return WELL_FORMED_DAY.test(value);
			case "number":
				return numberValue(value) !== null;
			case "checkbox":
				return checkboxValue(value) !== null;
			case "select":
			case "multi_select":
				return field.options.some(
					(option) => option.name.toLowerCase() === value.toLowerCase(),
				);
			case "person":
				return value.toLowerCase() === "me" || (await personExists(value));
		}
	};
	for (const field of fields) {
		if (await accepts(field)) return null;
	}

	const token = `field:${asToken(first.name)}`;
	switch (first.type) {
		case "date":
			return `“${first.name}” holds a day, so write it as YYYY-MM-DD, like ${token}=2026-11-01.`;
		case "number":
			return `“${first.name}” holds a number, so give one, like ${token}=3.`;
		case "checkbox":
			return `“${first.name}” is a checkbox, so give yes or no, like ${token}=yes.`;
		case "person":
			return `No member of this workspace is named “${value}”.`;
		default: {
			const names = [
				...new Set(
					fields.flatMap((field) => field.options.map((option) => option.name)),
				),
			];
			const shown = names.slice(0, 10).join(", ");
			return `“${first.name}” has no option named “${value}”.${
				names.length > 0
					? ` Its options are ${shown}${names.length > 10 ? ", …" : ""}.`
					: ""
			}`;
		}
	}
}
