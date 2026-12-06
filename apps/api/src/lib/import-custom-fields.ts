import type { CustomFieldOption, CustomFieldValue } from "@smelp/db";
import * as v from "valibot";
import { MAX_OPTIONS_PER_FIELD } from "./custom-field-define";
import { MAX_TEXT_LENGTH, MAX_URL_LENGTH } from "./custom-field-values";
import { Day } from "./day";
import { parseJiraDay } from "./jira-csv";

// How an import turns a source's custom field columns into smelp custom fields:
// which type to suggest for a column, and how each raw value becomes a stored
// value of the chosen type. Pure, like import-plan.ts.

/** The types a column can come in as. Checkbox has no clear source shape. */
export const IMPORT_FIELD_TYPES = [
	"text",
	"number",
	"date",
	"select",
	"multi_select",
	"person",
	"url",
] as const;
export type ImportFieldType = (typeof IMPORT_FIELD_TYPES)[number];
export type ImportFieldChoice = ImportFieldType | "skip";

/** A column with this many different values or fewer, some repeated, suggests a select. */
export const SELECT_MAX_DISTINCT = 20;
export const OPTION_NAME_MAX = 64;

const NUMBER = /^[+-]?\d+(?:[.,]\d+)?$/;

export function parseNumber(raw: string): number | null {
	const text = raw.trim();
	if (!NUMBER.test(text)) return null;
	const value = Number(text.replace(",", "."));
	return Number.isFinite(value) ? value : null;
}

export function parseDay(raw: string): string | null {
	const day = parseJiraDay(raw);
	return day && v.is(Day, day) ? day : null;
}

function isWebUrl(raw: string) {
	try {
		const { protocol } = new URL(raw);
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

/**
 * The type to suggest for a column, from every value it has:
 * - a repeated column (a multi-value field) is a multi select, when its values fit options
 * - person, when every value names someone the import already knows
 * - number, when every value is numeric
 * - date, when every value parses as a date
 * - select, when it has at most SELECT_MAX_DISTINCT different values and one repeats
 * - text otherwise
 */
export function suggestFieldType(
	values: string[],
	repeated: boolean,
	isPerson: (raw: string) => boolean,
): ImportFieldType {
	const distinct = new Set(values.map((value) => value.toLowerCase()));
	const fitsOptions =
		distinct.size <= MAX_OPTIONS_PER_FIELD &&
		values.every((value) => value.length <= OPTION_NAME_MAX);
	if (repeated) return fitsOptions ? "multi_select" : "text";
	if (values.every(isPerson)) return "person";
	if (values.every((value) => parseNumber(value) !== null)) return "number";
	if (values.every((value) => parseDay(value) !== null)) return "date";
	if (
		fitsOptions &&
		distinct.size <= SELECT_MAX_DISTINCT &&
		distinct.size < values.length
	) {
		return "select";
	}
	return "text";
}

export type Converted = {
	value: CustomFieldValue | null;
	/** Raw values that don't fit the type, with why. */
	skipped: { raw: string; reason: string }[];
};

export type ConvertContext = {
	/** Finds or adds the option for a name; null when the field is full. */
	option: (name: string) => CustomFieldOption | null;
	/** The smelp user a raw value names, or null when nobody matches. */
	person: (raw: string) => string | null;
};

/** One item's raw values for a column, as a value of the chosen type. */
export function convertValues(
	type: ImportFieldType,
	raws: string[],
	ctx: ConvertContext,
): Converted {
	const skipped: Converted["skipped"] = [];
	const skip = (raw: string, reason: string) => {
		skipped.push({ raw, reason });
		return null;
	};
	const single = <T>(read: (raw: string) => T | null): T | null => {
		const [first, ...rest] = raws;
		for (const raw of rest) skip(raw, "only one value fits");
		return first === undefined ? null : read(first);
	};

	switch (type) {
		case "text": {
			const text = raws.join(", ");
			if (text.length > MAX_TEXT_LENGTH) {
				return {
					value: skip(text, `longer than ${MAX_TEXT_LENGTH} characters`),
					skipped,
				};
			}
			return { value: text || null, skipped };
		}
		case "number":
			return {
				value: single((raw) => parseNumber(raw) ?? skip(raw, "not a number")),
				skipped,
			};
		case "date":
			return {
				value: single((raw) => parseDay(raw) ?? skip(raw, "not a date")),
				skipped,
			};
		case "url":
			return {
				value: single((raw) =>
					isWebUrl(raw) && raw.length <= MAX_URL_LENGTH
						? raw
						: skip(raw, "not an http or https link"),
				),
				skipped,
			};
		case "person":
			return {
				value: single(
					(raw) => ctx.person(raw) ?? skip(raw, "no matching member"),
				),
				skipped,
			};
		case "select":
			return {
				value: single((raw) => optionOf(raw, ctx, skip)),
				skipped,
			};
		case "multi_select": {
			const ids = new Set<string>();
			for (const raw of raws) {
				const id = optionOf(raw, ctx, skip);
				if (id) ids.add(id);
			}
			return { value: ids.size > 0 ? [...ids] : null, skipped };
		}
	}
}

function optionOf(
	raw: string,
	ctx: ConvertContext,
	skip: (raw: string, reason: string) => null,
) {
	if (raw.length > OPTION_NAME_MAX) {
		return skip(raw, `longer than ${OPTION_NAME_MAX} characters`);
	}
	return (
		ctx.option(raw)?.id ??
		skip(raw, `more than ${MAX_OPTIONS_PER_FIELD} different values`)
	);
}
