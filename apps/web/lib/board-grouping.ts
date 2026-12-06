import type { CustomFieldValue, tables } from "@smelp/db";
import {
	ISSUE_PRIORITIES,
	ISSUE_PRIORITY_INFO,
	type IssuePriority,
} from "./issue-priorities";

export const GROUP_BYS = ["assignee", "parent", "priority", "module"] as const;
type BuiltInGroupBy = (typeof GROUP_BYS)[number];
/** Grouping by a single select or person custom field, by its id. */
export type FieldGroupBy = `field:${string}`;
export type GroupBy = BuiltInGroupBy | FieldGroupBy;

const FIELD_PREFIX = "field:";
export const fieldGroupBy = (fieldId: string): FieldGroupBy =>
	`${FIELD_PREFIX}${fieldId}`;
/** The custom field a grouping is by, or null for a built-in one. */
export const groupedFieldId = (groupBy: GroupBy) =>
	groupBy.startsWith(FIELD_PREFIX) ? groupBy.slice(FIELD_PREFIX.length) : null;

type GroupField = {
	id: string;
	name: string;
	type: string;
	options: { id: string; name: string }[];
};

/** A field holding one option or one person at a time can group items. */
export const isGroupableField = (field: Pick<GroupField, "type">) =>
	field.type === "select" || field.type === "person";

export const GROUP_BY_LABELS: Record<BuiltInGroupBy, string> = {
	assignee: "Assignee",
	parent: "Parent",
	priority: "Priority",
	module: "Module",
};

export const isGroupBy = (value: unknown): value is GroupBy =>
	GROUP_BYS.includes(value as BuiltInGroupBy) ||
	(typeof value === "string" &&
		value.startsWith(FIELD_PREFIX) &&
		value.length > FIELD_PREFIX.length);

type GroupableIssue = Pick<
	tables["issue"],
	"id" | "title" | "assignee" | "parentId" | "priority" | "moduleId"
> & { customFields?: Record<string, CustomFieldValue> };

type GroupContext = {
	members: { userId: string; displayName: string }[];
	modules: { id: string; name: string }[];
	/** Every item in the project in backlog order, to name and order parents. */
	issues: Pick<tables["issue"], "id" | "title">[];
	/** The project's custom fields, to name a field's groups. */
	fields?: GroupField[];
};

/**
 * One swimlane or list section. `value` is what the grouped field holds for its
 * items: null for the "Unassigned"-style group.
 */
export type IssueGroup = { key: string; value: string | null; label: string };

// Values carry a prefix, so none can pass for the empty group's key.
const NONE_KEY = "none";
const keyOf = (value: string | null) =>
	value === null ? NONE_KEY : `=${value}`;

export function groupValue(
	issue: GroupableIssue,
	groupBy: GroupBy,
): string | null {
	const fieldId = groupedFieldId(groupBy);
	if (fieldId !== null) {
		const value = issue.customFields?.[fieldId];
		return typeof value === "string" ? value : null;
	}
	switch (groupBy as BuiltInGroupBy) {
		case "assignee":
			return issue.assignee;
		case "parent":
			return issue.parentId;
		case "priority":
			return issue.priority;
		case "module":
			return issue.moduleId;
	}
}

export const groupKeyOf = (issue: GroupableIssue, groupBy: GroupBy) =>
	keyOf(groupValue(issue, groupBy));

const NONE_LABELS: Record<Exclude<BuiltInGroupBy, "priority">, string> = {
	assignee: "Unassigned",
	parent: "No parent",
	module: "No module",
};

/**
 * The groups that hold at least one of the items, in a fixed order, plus the
 * group for items with no value, which always shows so cards can be dropped
 * there. Priorities run from urgent down to none.
 */
export function issueGroups(
	issues: readonly GroupableIssue[],
	groupBy: GroupBy,
	context: GroupContext,
): IssueGroup[] {
	const present = new Set(issues.map((issue) => groupValue(issue, groupBy)));
	const group = (value: string | null, label: string): IssueGroup => ({
		key: keyOf(value),
		value,
		label,
	});

	if (groupBy === "priority") {
		return [...ISSUE_PRIORITIES]
			.reverse()
			.filter((priority) => priority === "none" || present.has(priority))
			.map((priority) => group(priority, ISSUE_PRIORITY_INFO[priority].label));
	}

	const fieldId = groupedFieldId(groupBy);
	const field = fieldId
		? context.fields?.find((each) => each.id === fieldId)
		: undefined;
	const people = () =>
		context.members
			.map((member) => ({ id: member.userId, name: member.displayName }))
			.sort((a, b) => a.name.localeCompare(b.name));
	const named = (() => {
		if (fieldId !== null) {
			if (field?.type === "person") return people();
			return field?.options ?? [];
		}
		switch (groupBy as Exclude<BuiltInGroupBy, "priority">) {
			case "assignee":
				return people();
			case "parent":
				return context.issues.map((issue) => ({
					id: issue.id,
					name: `${issue.id} ${issue.title}`,
				}));
			case "module":
				return context.modules;
		}
	})();
	const known = new Set(named.map((item) => item.id));
	// A value nothing names, like a former member's id, still gets its own group.
	const unknown = [...present].filter(
		(value): value is string => value !== null && !known.has(value),
	);
	return [
		...named
			.filter((item) => present.has(item.id))
			.map((item) => group(item.id, item.name)),
		...unknown.sort().map((value) => group(value, value)),
		group(
			null,
			fieldId !== null
				? `No ${field?.name ?? "value"}`
				: NONE_LABELS[groupBy as Exclude<BuiltInGroupBy, "priority">],
		),
	];
}

/** The change that moves an item into the group holding `value`. */
export function groupChange(
	groupBy: GroupBy,
	value: string | null,
):
	| { assignee: string | null }
	| { parentId: string | null }
	| { priority: IssuePriority }
	| { moduleId: string | null }
	| { customFields: Record<string, string | null> } {
	const fieldId = groupedFieldId(groupBy);
	if (fieldId !== null) return { customFields: { [fieldId]: value } };
	switch (groupBy as BuiltInGroupBy) {
		case "assignee":
			return { assignee: value };
		case "parent":
			return { parentId: value };
		case "priority":
			return { priority: (value ?? "none") as IssuePriority };
		case "module":
			return { moduleId: value };
	}
}
