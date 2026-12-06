import type { GroupField, GroupValue } from "@smelp/api";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
	ISSUE_PRIORITY_INFO,
	type IssuePriority,
} from "#/lib/issue-priorities";
import { ISSUE_TYPE_INFO, type IssueType } from "#/lib/issue-types";
import { withFilter } from "#/lib/search-drilldown";

// Mirrors GROUP_FIELDS in apps/api/src/lib/issue-aggregate.ts.
export const GROUP_FIELD_ITEMS: { value: GroupField; label: string }[] = [
	{ value: "state", label: "State" },
	{ value: "assignee", label: "Assignee" },
	{ value: "priority", label: "Priority" },
	{ value: "type", label: "Type" },
	{ value: "label", label: "Label" },
	{ value: "project", label: "Project" },
	{ value: "cycle", label: "Cycle" },
	{ value: "module", label: "Module" },
];

export const groupFieldLabel = (field: GroupField) =>
	GROUP_FIELD_ITEMS.find((item) => item.value === field)?.label ?? field;

/** A value as people read it: "No priority" rather than "none". */
export function valueLabel(value: GroupValue): string {
	if (value.filter?.startsWith("priority:")) {
		return value.key === "none"
			? "No priority"
			: (ISSUE_PRIORITY_INFO[value.key as IssuePriority]?.label ?? value.label);
	}
	if (value.filter?.startsWith("type:")) {
		return ISSUE_TYPE_INFO[value.key as IssueType]?.label ?? value.label;
	}
	return value.label;
}

/** A search link for the query narrowed to these values, or plain text when one can't be searched for. */
export function DrillLink({
	workspaceId,
	query,
	values,
	className,
	children,
	label,
}: {
	workspaceId: string;
	query: string;
	values: GroupValue[];
	className?: string;
	children: ReactNode;
	/** The link's accessible name, when its text alone doesn't say enough. */
	label?: string;
}) {
	const filters = values.map((value) => value.filter);
	if (filters.some((filter) => filter === null)) {
		return <span className={className}>{children}</span>;
	}
	return (
		<Link
			to="/$id/search"
			params={{ id: workspaceId }}
			search={{ q: drillQuery(query, values) }}
			className={className}
			aria-label={label}
		>
			{children}
		</Link>
	);
}

export const drillQuery = (query: string, values: GroupValue[]) =>
	values.reduce(
		(narrowed, value) =>
			value.filter ? withFilter(narrowed, value.filter) : narrowed,
		query,
	);

/** The footer every chart gadget has: what it counted and a way to the search. */
export function GadgetFooter({
	workspaceId,
	query,
	children,
}: {
	workspaceId: string;
	query: string;
	children?: ReactNode;
}) {
	return (
		<p className="flex flex-wrap items-center justify-between gap-x-3 text-xs text-muted-foreground">
			<span>{children}</span>
			<Link
				to="/$id/search"
				params={{ id: workspaceId }}
				search={{ q: query }}
				className="underline-offset-3 hover:underline"
			>
				Open in search
			</Link>
		</p>
	);
}

export const itemCount = (count: number) =>
	count === 1 ? "1 work item" : `${count} work items`;
