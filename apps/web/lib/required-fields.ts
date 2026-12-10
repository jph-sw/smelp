import type { DEFAULTS, RequiredField } from "@smelp/db";

// Mirrors DEFAULTS.REQUIRED_FIELDS in @smelp/db, which the API enforces.
export const REQUIRED_FIELDS = [
	"assignee",
	"estimate",
	"dueDate",
	"priority",
	"label",
	"description",
	"cycle",
	"module",
] as const satisfies typeof DEFAULTS.REQUIRED_FIELDS;

export const REQUIRED_FIELD_LABELS: Record<RequiredField, string> = {
	assignee: "Assignee",
	estimate: "Estimate",
	dueDate: "Due date",
	priority: "Priority",
	label: "Label",
	description: "Description",
	cycle: "Cycle",
	module: "Module",
};

// How a sentence names each field: "needs an assignee and an estimate".
const REQUIRED_FIELD_NOUNS: Record<RequiredField, string> = {
	assignee: "an assignee",
	estimate: "an estimate",
	dueDate: "a due date",
	priority: "a priority",
	label: "a label",
	description: "a description",
	cycle: "a cycle",
	module: "a module",
};

export function requiredFieldsSentence(fields: readonly RequiredField[]) {
	const nouns = fields.map((field) => REQUIRED_FIELD_NOUNS[field]);
	return nouns.length <= 1
		? (nouns[0] ?? "")
		: `${nouns.slice(0, -1).join(", ")} and ${nouns.at(-1)}`;
}

// A state's stored list, as the API reads it: JSON, in the canonical order.
export function requiredFieldsOf(
	state: { requiredFields?: string } | null | undefined,
): RequiredField[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(state?.requiredFields ?? "[]");
	} catch {
		return [];
	}
	return Array.isArray(parsed)
		? REQUIRED_FIELDS.filter((field) => parsed.includes(field))
		: [];
}

// What an item has, once the change it is part of applies. A description left
// out isn't known, as on a board card, and is checked by whoever knows it.
export type RequiredFieldItem = {
	assignee: string | null;
	estimate: number | null;
	dueDate: string | null;
	priority: string;
	labelIds: string[];
	description?: string;
	cycleId: string | null;
	moduleId: string | null;
};

const LACKS: Record<RequiredField, (item: RequiredFieldItem) => boolean> = {
	assignee: (item) => !item.assignee,
	estimate: (item) => item.estimate === null,
	dueDate: (item) => !item.dueDate,
	priority: (item) => item.priority === "none",
	label: (item) => item.labelIds.length === 0,
	description: (item) =>
		item.description !== undefined && item.description.trim() === "",
	cycle: (item) => !item.cycleId,
	module: (item) => !item.moduleId,
};

export const missingRequiredFields = (
	required: readonly RequiredField[],
	item: RequiredFieldItem,
): RequiredField[] => required.filter((field) => LACKS[field](item));

// What the dialog collects: only the fields asked for are set.
export type RequiredFieldValues = {
	assignee?: string;
	estimate?: number;
	dueDate?: string;
	priority?: "low" | "medium" | "high" | "urgent";
	labelIds?: string[];
	description?: string;
	cycleId?: string;
	moduleId?: string;
};

// For a move of many items: which of them lack each required field. Fields no
// item lacks are left out, and so is the description, which a list row doesn't
// carry and which can't sensibly be the same for every item.
export function lackingByField(
	required: readonly RequiredField[],
	items: readonly (RequiredFieldItem & { id: string })[],
): Map<RequiredField, string[]> {
	const lacking = new Map<RequiredField, string[]>();
	for (const field of required) {
		if (field === "description") continue;
		const ids = items.filter((item) => LACKS[field](item)).map((i) => i.id);
		if (ids.length > 0) lacking.set(field, ids);
	}
	return lacking;
}
