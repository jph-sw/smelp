import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { StateDot } from "#/components/issue/state-dot";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import type { orpc } from "#/lib/orpc";
import type { SearchSortColumn } from "#/lib/search-results-sort";
import { cn, formatRelativeTime } from "#/lib/utils";

export type WorkItemRow = Awaited<
	ReturnType<typeof orpc.issues.search>
>[number];

/** The columns a list may leave out. Key and title always show. */
export const OPTIONAL_COLUMNS = [
	"project",
	"state",
	"assignee",
	"updated",
] as const satisfies readonly SearchSortColumn[];
export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number];

export const COLUMN_LABELS: Record<SearchSortColumn, string> = {
	key: "Key",
	title: "Title",
	project: "Project",
	state: "State",
	assignee: "Assignee",
	updated: "Updated",
};

// Narrow lists drop the less telling columns first. Container queries, so a
// small dashboard gadget narrows like a phone does.
const HIDE_WHEN_NARROW: Partial<Record<SearchSortColumn, string>> = {
	project: "@max-lg:hidden",
	assignee: "@max-2xl:hidden",
	updated: "@max-2xl:hidden",
};

export type ColumnHeadProps = {
	column: SearchSortColumn;
	label: string;
	className?: string;
};

function PlainHead({ label, className }: ColumnHeadProps) {
	return (
		<TableHead className={cn("h-8 text-xs", className)}>{label}</TableHead>
	);
}

/**
 * The work item rows of the search results page, shared with the dashboard's
 * Work items gadget. `head` replaces each column's header, like a sort link.
 */
export function WorkItemTable({
	workspaceId,
	rows,
	columns = OPTIONAL_COLUMNS,
	head: Head = PlainHead,
	className,
}: {
	workspaceId: string;
	rows: WorkItemRow[];
	columns?: readonly OptionalColumn[];
	head?: (props: ColumnHeadProps) => ReactNode;
	className?: string;
}) {
	const shown = (["key", "title", ...OPTIONAL_COLUMNS] as const).filter(
		(column) =>
			column === "key" ||
			column === "title" ||
			columns.includes(column as OptionalColumn),
	);
	const cells: Record<
		SearchSortColumn,
		(issue: WorkItemRow) => { node: ReactNode; className?: string }
	> = {
		key: (issue) => ({
			node: issue.id,
			className: "whitespace-nowrap font-mono text-xs text-muted-foreground",
		}),
		title: (issue) => ({
			node: (
				<Link
					to="/$id/browse/$issueId"
					params={{ id: workspaceId, issueId: issue.id }}
					className="block truncate font-medium hover:underline"
					title={issue.title}
				>
					{issue.title}
				</Link>
			),
			className: "max-w-0 w-full",
		}),
		project: (issue) => ({
			node: (
				<>
					{issue.projectName}
					{issue.projectArchived && (
						<span className="text-muted-foreground"> · Archived</span>
					)}
				</>
			),
			className: "whitespace-nowrap",
		}),
		state: (issue) => ({
			node: (
				<span className="flex items-center gap-2">
					<StateDot color={issue.stateColor} />
					{issue.stateName}
				</span>
			),
			className: "whitespace-nowrap",
		}),
		assignee: (issue) => ({
			node: issue.assigneeName ?? (
				<span className="text-muted-foreground">No one</span>
			),
			className: "whitespace-nowrap",
		}),
		updated: (issue) => ({
			node: formatRelativeTime(issue.updatedAt),
			className: "whitespace-nowrap text-muted-foreground",
		}),
	};

	return (
		<div className={cn("@container", className)}>
			<Table>
				<TableHeader>
					<TableRow>
						{shown.map((column) => (
							<Head
								key={column}
								column={column}
								label={COLUMN_LABELS[column]}
								className={HIDE_WHEN_NARROW[column]}
							/>
						))}
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((issue) => (
						<TableRow key={issue.id}>
							{shown.map((column) => {
								const cell = cells[column](issue);
								return (
									<TableCell
										key={column}
										className={cn(cell.className, HIDE_WHEN_NARROW[column])}
									>
										{cell.node}
									</TableCell>
								);
							})}
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}
