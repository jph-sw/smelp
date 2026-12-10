import { ORPCError } from "@orpc/server";
import { DEFAULTS, type RequiredField, type tables } from "@smelp/db";
import type { SQL } from "bun";

// How the error names each field: "needs an assignee and an estimate".
export const REQUIRED_FIELD_NOUNS: Record<RequiredField, string> = {
	assignee: "an assignee",
	estimate: "an estimate",
	dueDate: "a due date",
	priority: "a priority",
	label: "a label",
	description: "a description",
	cycle: "a cycle",
	module: "a module",
};

const isRequiredField = (value: unknown): value is RequiredField =>
	(DEFAULTS.REQUIRED_FIELDS as readonly unknown[]).includes(value);

// The stored list, in the canonical order, without duplicates or names this
// version doesn't know.
export function parseRequiredFields(json: string | null | undefined) {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json ?? "[]");
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	return DEFAULTS.REQUIRED_FIELDS.filter((field) => parsed.includes(field));
}

export const normalizeRequiredFields = (fields: string[]) =>
	DEFAULTS.REQUIRED_FIELDS.filter((field) =>
		fields.some((name) => name === field && isRequiredField(name)),
	);

// What an item is checked against: its values once the change is applied.
export type RequiredFieldValues = Pick<
	tables["issue"],
	| "assignee"
	| "estimate"
	| "dueDate"
	| "priority"
	| "description"
	| "cycleId"
	| "moduleId"
> & { labelCount: number };

// Whether an item lacks the field: a priority other than none counts as set.
const LACKS: Record<RequiredField, (item: RequiredFieldValues) => boolean> = {
	assignee: (item) => !item.assignee,
	estimate: (item) => item.estimate === null,
	dueDate: (item) => !item.dueDate,
	priority: (item) => item.priority === "none",
	label: (item) => item.labelCount === 0,
	description: (item) => item.description.trim() === "",
	cycle: (item) => !item.cycleId,
	module: (item) => !item.moduleId,
};

export const missingRequiredFields = (
	required: readonly RequiredField[],
	item: RequiredFieldValues,
): RequiredField[] => required.filter((field) => LACKS[field](item));

const list = (words: string[]) =>
	words.length <= 1
		? (words[0] ?? "")
		: `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

export function requiredFieldsError(
	stateName: string,
	missing: RequiredField[],
	count: { lacking: number; of: number } = { lacking: 1, of: 1 },
) {
	const nouns = list(missing.map((field) => REQUIRED_FIELD_NOUNS[field]));
	const who =
		count.of === 1
			? "A work item needs"
			: `${count.lacking} of these work items ${count.lacking === 1 ? "needs" : "need"}`;
	return new ORPCError("BAD_REQUEST", {
		message: `${who} ${nouns} to move to ${stateName}. Set ${missing.length === 1 ? "it" : "them"} in the same change.`,
		data: { requiredFields: missing, state: stateName },
	});
}

async function requirementsOf(db: SQL, stateId: string) {
	const [state] = (await db`
		SELECT name, requiredFields FROM state WHERE id = ${stateId}
	`) as Pick<tables["state"], "name" | "requiredFields">[];
	return state
		? { name: state.name, required: parseRequiredFields(state.requiredFields) }
		: null;
}

// What one item lacks to enter a state, with the state's name, or null when it
// has everything. The label count is read only when the state asks for a label.
async function missingToEnter(
	db: SQL,
	stateId: string,
	item: Omit<RequiredFieldValues, "labelCount">,
	labelCount: () => Promise<number> | number,
) {
	const state = await requirementsOf(db, stateId);
	if (!state || state.required.length === 0) return null;
	const labels = state.required.includes("label") ? await labelCount() : 1;
	const missing = missingRequiredFields(state.required, {
		...item,
		labelCount: labels,
	});
	return missing.length > 0 ? { name: state.name, missing } : null;
}

// Refuses to put one item in a state while it lacks what the state asks for.
export async function requireFieldsToEnter(
	db: SQL,
	stateId: string,
	item: Omit<RequiredFieldValues, "labelCount">,
	labelCount: () => Promise<number> | number,
) {
	const lacking = await missingToEnter(db, stateId, item, labelCount);
	if (lacking) throw requiredFieldsError(lacking.name, lacking.missing);
}

// The same for the moves nobody makes by hand, automation and forge rules: says
// why the item can't enter the state instead of throwing, so the caller can
// skip the move and log it. Null when it may.
export async function fieldsToEnterRefusal(
	db: SQL,
	stateId: string,
	item: Omit<RequiredFieldValues, "labelCount"> & { id: string },
) {
	const lacking = await missingToEnter(db, stateId, item, () =>
		labelCountOf(db, item.id),
	);
	if (!lacking) return null;
	const nouns = list(
		lacking.missing.map((field) => REQUIRED_FIELD_NOUNS[field]),
	);
	return `${item.id} needs ${nouns} to move to ${lacking.name}.`;
}

// The same for many items entering one state, named together in one error.
export async function requireFieldsToEnterAll(
	db: SQL,
	stateId: string,
	items: Omit<RequiredFieldValues, "labelCount">[],
	labelCounts: () => Promise<number[]> | number[],
) {
	if (items.length === 0) return;
	const state = await requirementsOf(db, stateId);
	if (!state || state.required.length === 0) return;
	const counts = state.required.includes("label")
		? await labelCounts()
		: items.map(() => 1);
	const missing = new Set<RequiredField>();
	let lacking = 0;
	items.forEach((item, index) => {
		const fields = missingRequiredFields(state.required, {
			...item,
			labelCount: counts[index] ?? 0,
		});
		if (fields.length > 0) lacking += 1;
		for (const field of fields) missing.add(field);
	});
	if (lacking > 0) {
		throw requiredFieldsError(
			state.name,
			state.required.filter((field) => missing.has(field)),
			{ lacking, of: items.length },
		);
	}
}

export async function labelCountOf(db: SQL, issueId: string) {
	const [row] = (await db`
		SELECT COUNT(*) AS n FROM issue_label WHERE issueId = ${issueId}
	`) as { n: number }[];
	return row?.n ?? 0;
}

// A bulk change: only items that enter the state are checked, with the fields
// and labels the same change sets.
export async function requireFieldsToEnterBulk(
	db: SQL,
	stateId: string,
	input: Partial<
		Pick<tables["issue"], "priority" | "assignee" | "cycleId" | "moduleId">
	>,
	items: tables["issue"][],
	labels: { added: tables["issue_label"][]; removed: tables["issue_label"][] },
) {
	const entering = items.filter((item) => item.state !== stateId);
	const pick = <K extends keyof typeof input>(item: tables["issue"], key: K) =>
		input[key] === undefined ? item[key] : (input[key] as tables["issue"][K]);
	await requireFieldsToEnterAll(
		db,
		stateId,
		entering.map((item) => ({
			...item,
			priority: pick(item, "priority"),
			assignee: pick(item, "assignee"),
			cycleId: pick(item, "cycleId"),
			moduleId: pick(item, "moduleId"),
		})),
		async () => {
			const ids = entering.map((item) => item.id);
			const rows = (await db`
				SELECT issueId, COUNT(*) AS n FROM issue_label
				WHERE issueId IN ${db(ids)} GROUP BY issueId
			`) as { issueId: string; n: number }[];
			const counts = new Map(rows.map((row) => [row.issueId, row.n]));
			const shift = (links: tables["issue_label"][], by: number) => {
				for (const { issueId } of links) {
					counts.set(issueId, (counts.get(issueId) ?? 0) + by);
				}
			};
			shift(labels.added, 1);
			shift(labels.removed, -1);
			return ids.map((id) => counts.get(id) ?? 0);
		},
	);
}
