import { type QueryClient, useSuspenseQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { StateDot } from "#/components/issue/state-dot";
import {
	type MyIssueList,
	myDueIssuesQueryOptions,
	myIssuesQueryOptions,
} from "#/lib/data/issue";
import { addDays, formatDay, formatShortDay } from "#/lib/day";
import { isOverdue, localDay } from "#/lib/due-date";
import { cn } from "#/lib/utils";

const DUE_SOON_DAYS = 7;

type MyIssue = Awaited<
	ReturnType<NonNullable<ReturnType<typeof myIssuesQueryOptions>["queryFn"]>>
>[number];

const dueBy = (today: string) => addDays(today, DUE_SOON_DAYS);

const LISTS: {
	value: MyIssueList;
	label: string;
	empty: string;
}[] = [
	{
		value: "assigned",
		label: "Assigned",
		empty: "Nothing open is assigned to you.",
	},
	{
		value: "created",
		label: "Created by me",
		empty: "Nothing you filed is still open.",
	},
	{
		value: "watching",
		label: "Watching",
		empty: "You don't watch any open items that someone else owns.",
	},
];

export const prefetchMyWork = (queryClient: QueryClient, workspaceId: string) =>
	Promise.all([
		...LISTS.map(({ value }) =>
			queryClient.ensureQueryData(
				myIssuesQueryOptions({ workspaceId, list: value }),
			),
		),
		queryClient.ensureQueryData(
			myDueIssuesQueryOptions({ workspaceId, dueBy: dueBy(localDay()) }),
		),
	]);

export function MyWork({ workspaceId }: { workspaceId: string }) {
	const today = localDay();
	const [due, ...listed] = useSuspenseQueries({
		queries: [
			myDueIssuesQueryOptions({ workspaceId, dueBy: dueBy(today) }),
			...LISTS.map(({ value }) =>
				myIssuesQueryOptions({ workspaceId, list: value }),
			),
		],
	}).map((query) => query.data);
	const lists = LISTS.map((list, i) => ({ ...list, items: listed[i] }));

	return (
		<section className="space-y-2" aria-label="My work">
			<h2 className="text-xs font-medium text-muted-foreground">My work</h2>
			<Tabs defaultValue="assigned">
				<TabsList aria-label="My work lists" className="flex flex-wrap">
					{lists.map(({ value, label, items }) => (
						<TabsTab key={value} value={value}>
							{label} <Count n={items.length} />
						</TabsTab>
					))}
					<TabsTab value="due">
						Overdue and due soon <Count n={due.length} />
					</TabsTab>
				</TabsList>
				{lists.map(({ value, empty, items }) => (
					<TabsPanel key={value} value={value} className="pt-2">
						<IssuesByProject
							workspaceId={workspaceId}
							issues={items}
							empty={empty}
							today={today}
						/>
					</TabsPanel>
				))}
				<TabsPanel value="due" className="pt-2">
					<IssuesByProject
						workspaceId={workspaceId}
						issues={due}
						empty={`Nothing of yours is overdue or due in the next ${DUE_SOON_DAYS} days.`}
						today={today}
						showDueDate
					/>
				</TabsPanel>
			</Tabs>
		</section>
	);
}

function Count({ n }: { n: number }) {
	return <span className="text-muted-foreground tabular-nums">{n}</span>;
}

export function IssuesByProject({
	workspaceId,
	issues,
	empty,
	today,
	showDueDate = false,
}: {
	workspaceId: string;
	issues: MyIssue[];
	empty: string;
	today: string;
	showDueDate?: boolean;
}) {
	if (issues.length === 0)
		return <p className="p-2 text-sm text-muted-foreground">{empty}</p>;

	const byProject = new Map<string, MyIssue[]>();
	for (const issue of issues)
		byProject.set(issue.projectId, [
			...(byProject.get(issue.projectId) ?? []),
			issue,
		]);
	return (
		<div className="space-y-3">
			{[...byProject].map(([projectId, projectIssues]) => {
				const headingId = `my-work-${projectId}-${showDueDate ? "due" : "list"}`;
				return (
					<section key={projectId} aria-labelledby={headingId}>
						<h3
							id={headingId}
							className="px-2 pb-1 text-xs font-medium text-muted-foreground"
						>
							{projectIssues[0]?.projectName}
						</h3>
						{projectIssues.map((issue) => (
							<IssueRow
								key={issue.id}
								workspaceId={workspaceId}
								issue={issue}
								overdue={
									showDueDate && isOverdue(issue.dueDate, undefined, today)
								}
								showDueDate={showDueDate}
							/>
						))}
					</section>
				);
			})}
		</div>
	);
}

function IssueRow({
	workspaceId,
	issue,
	overdue,
	showDueDate,
}: {
	workspaceId: string;
	issue: MyIssue;
	overdue: boolean;
	showDueDate: boolean;
}) {
	return (
		<Link
			to="/$id/browse/$issueId"
			params={{ id: workspaceId, issueId: issue.id }}
			className="flex items-center gap-3 rounded-md p-2 transition-colors duration-150 hover:bg-muted"
		>
			<StateDot color={issue.stateColor} title={issue.stateName} />
			<span className="min-w-0 flex-1">
				<span className="block truncate text-sm font-medium">
					{issue.title}
				</span>
				<span className="block truncate text-xs text-muted-foreground">
					{issue.id}, {issue.stateName}
				</span>
			</span>
			{showDueDate && issue.dueDate && (
				<span
					className={cn(
						"shrink-0 text-xs text-muted-foreground",
						overdue && "font-medium text-destructive",
					)}
					title={formatDay(issue.dueDate)}
				>
					{overdue ? "Overdue, " : "Due "}
					{formatShortDay(issue.dueDate)}
				</span>
			)}
		</Link>
	);
}
