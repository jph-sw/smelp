import type { tables } from "@smelp/db";
import {
	ISSUE_PRIORITIES,
	ISSUE_PRIORITY_INFO,
	type IssuePriority,
} from "./issue-priorities";

export const GROUP_BYS = ["assignee", "parent", "priority", "module"] as const;
export type GroupBy = (typeof GROUP_BYS)[number];

export const GROUP_BY_LABELS: Record<GroupBy, string> = {
	assignee: "Assignee",
	parent: "Parent",
	priority: "Priority",
	module: "Module",
};

export const isGroupBy = (value: unknown): value is GroupBy =>
	GROUP_BYS.includes(value as GroupBy);

type GroupableIssue = Pick<
	tables["issue"],
	"id" | "title" | "assignee" | "parentId" | "priority" | "moduleId"
>;

type GroupContext = {
	members: { userId: string; displayName: string }[];
	modules: { id: string; name: string }[];
	/** Every item in the project in backlog order, to name and order parents. */
	issues: Pick<tables["issue"], "id" | "title">[];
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

export function groupValue(issue: GroupableIssue, groupBy: GroupBy) {
	switch (groupBy) {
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

const NONE_LABELS: Record<Exclude<GroupBy, "priority">, string> = {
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

	const named = (() => {
		switch (groupBy) {
			case "assignee":
				return context.members
					.map((member) => ({ id: member.userId, name: member.displayName }))
					.sort((a, b) => a.name.localeCompare(b.name));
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
		group(null, NONE_LABELS[groupBy]),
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
	| { moduleId: string | null } {
	switch (groupBy) {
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
