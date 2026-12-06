export const CUSTOM_FIELD_TYPES = [
	"text",
	"number",
	"date",
	"select",
	"multi_select",
	"person",
	"url",
	"checkbox",
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

/** The types whose values pick from the field's options. */
export const CUSTOM_FIELD_SELECT_TYPES = [
	"select",
	"multi_select",
] as const satisfies readonly CustomFieldType[];

/** One choice of a select or multi select field. Values refer to it by id. */
export type CustomFieldOption = { id: string; name: string };

export type custom_field = {
	id: string;
	projectId: string;
	name: string;
	type: CustomFieldType;
	/** A JSON array of CustomFieldOption, in the order they are offered; [] unless the type is a select. */
	options: string;
	/** Where the field sits in the project's list, from 0. */
	position: number;
	createdAt: number;
	updatedAt: number;
};

/**
 * A work item's value for one field, as JSON: a string for text, url and date
 * (YYYY-MM-DD), a number, an option id for select, an array of option ids for
 * multi select, a user id for person, or a boolean for checkbox.
 */
export type custom_field_value = {
	fieldId: string;
	issueId: string;
	value: string;
	updatedAt: number;
};
