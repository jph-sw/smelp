import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ProjectHeader } from "#/components/project/project-header";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	INSIGHT_PERIODS,
	type InsightPeriod,
	isInsightPeriod,
	type ProjectInsights,
	projectInsightsQueryOptions,
} from "#/lib/data/insights";
import { projectQueryOptions } from "#/lib/data/project";
import { ensureProjectAccessData } from "#/lib/data/project-members";
import { formatShortDay } from "#/lib/day";
import { daysSince, formatDuration } from "#/lib/duration";
import { formatShortPoints } from "#/lib/points";

const DEFAULT_PERIOD: InsightPeriod = 90;

export const Route = createFileRoute(
	"/(workspace)/$id/projects/$projectId/insights",
)({
	component: RouteComponent,
	validateSearch: (
		search: Record<string, unknown>,
	): { days?: InsightPeriod } =>
		isInsightPeriod(search.days) ? { days: search.days } : {},
	loaderDeps: ({ search }) => ({ days: search.days ?? DEFAULT_PERIOD }),
	loader: async ({
		context: { queryClient },
		params: { projectId },
		deps: { days },
	}) => {
		await Promise.all([
			queryClient.ensureQueryData(
				projectInsightsQueryOptions({ projectId, days }),
			),
			ensureProjectAccessData(queryClient, projectId),
		]);
	},
});

const PERIOD_ITEMS = INSIGHT_PERIODS.map((days) => ({
	value: String(days),
	label: `Last ${days} days`,
}));

function RouteComponent() {
	const { projectId, id: workspaceId } = Route.useParams();
	const days = Route.useSearch().days ?? DEFAULT_PERIOD;
	const navigate = Route.useNavigate();
	const { data: project } = useSuspenseQuery(
		projectQueryOptions({ projectId }),
	);
	usePageTitle(`${project.name} insights`);
	const { data: insights } = useSuspenseQuery(
		projectInsightsQueryOptions({ projectId, days }),
	);

	return (
		<div className="flex h-full w-full min-h-0 flex-col overflow-hidden">
			<ProjectHeader
				workspaceId={workspaceId}
				projectId={projectId}
				section="insights"
			/>
			<div className="min-h-0 flex-1 overflow-y-auto p-4">
				<div className="mx-auto flex max-w-3xl flex-col gap-6">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h1 className="text-lg font-medium">Insights</h1>
						<Select
							items={PERIOD_ITEMS}
							value={String(days)}
							onValueChange={(value) => {
								const next = Number(value);
								if (!isInsightPeriod(next)) return;
								navigate({
									search: { days: next === DEFAULT_PERIOD ? undefined : next },
									replace: true,
								});
							}}
						>
							<SelectTrigger aria-label="Period" className="w-40">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{PERIOD_ITEMS.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>

					<section className="flex flex-col gap-2">
						<h2 className="text-sm font-medium text-muted-foreground">
							Time to done
						</h2>
						<div className="grid gap-2 sm:grid-cols-2">
							<FlowTimeCard
								title="Cycle time"
								hint="From first started to done"
								time={insights.cycleTime}
							/>
							<FlowTimeCard
								title="Lead time"
								hint="From created to done"
								time={insights.leadTime}
							/>
						</div>
					</section>

					<section className="flex flex-col gap-2">
						<h2 className="text-sm font-medium text-muted-foreground">
							Throughput
						</h2>
						<ThroughputChart weeks={insights.throughput} />
					</section>

					<section className="flex flex-col gap-2">
						<h2 className="text-sm font-medium text-muted-foreground">
							Blocked
						</h2>
						{insights.blocked.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								Nothing open is blocked by open work.
							</p>
						) : (
							<ul className="flex flex-col divide-y rounded-lg border">
								{insights.blocked.map((item) => (
									<li
										key={item.id}
										className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm"
									>
										<Link
											to="/$id/browse/$issueId"
											params={{ id: workspaceId, issueId: item.id }}
											className="flex min-w-0 items-center gap-2 hover:underline"
										>
											<span className="shrink-0 text-muted-foreground">
												{item.id}
											</span>
											<span className="truncate">{item.title}</span>
										</Link>
										<span className="ms-auto text-xs text-muted-foreground">
											Open {daysSince(item.createdAt)} · blocked{" "}
											{daysSince(item.blockedSince)}
										</span>
									</li>
								))}
							</ul>
						)}
					</section>

					<section className="flex flex-col gap-2">
						<h2 className="text-sm font-medium text-muted-foreground">
							Open work by assignee
						</h2>
						<Workload rows={insights.workload} />
					</section>
				</div>
			</div>
		</div>
	);
}

function FlowTimeCard({
	title,
	hint,
	time,
}: {
	title: string;
	hint: string;
	time: ProjectInsights["cycleTime"];
}) {
	return (
		<div className="flex flex-col gap-2 rounded-lg border p-3">
			<div className="flex flex-col">
				<span className="font-medium">{title}</span>
				<span className="text-xs text-muted-foreground">{hint}</span>
			</div>
			{time.median === null || time.p85 === null ? (
				<p className="text-sm text-muted-foreground">
					Nothing was done in this period.
				</p>
			) : (
				<dl className="grid grid-cols-2 gap-2">
					<div>
						<dt className="text-xs text-muted-foreground">Median</dt>
						<dd className="text-lg font-medium tabular-nums">
							{formatDuration(time.median)}
						</dd>
					</div>
					<div>
						<dt className="text-xs text-muted-foreground">85th percentile</dt>
						<dd className="text-lg font-medium tabular-nums">
							{formatDuration(time.p85)}
						</dd>
					</div>
					<div className="col-span-2 text-xs text-muted-foreground">
						From {time.count} {time.count === 1 ? "item" : "items"}
					</div>
				</dl>
			)}
		</div>
	);
}

function ThroughputChart({ weeks }: { weeks: ProjectInsights["throughput"] }) {
	const total = weeks.reduce((sum, week) => sum + week.items, 0);
	const max = Math.max(1, ...weeks.map((week) => week.items));
	const first = weeks[0];
	const last = weeks[weeks.length - 1];

	return (
		<div className="flex flex-col gap-3 rounded-lg border p-3">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
				<span>
					Done in this period:{" "}
					<span className="font-medium text-foreground">{total}</span>
				</span>
				{weeks.length > 0 && (
					<span>
						Per week:{" "}
						<span className="font-medium text-foreground">
							{Math.round((total / weeks.length) * 10) / 10}
						</span>
					</span>
				)}
			</div>
			<ul className="sr-only">
				{weeks.map((week) => (
					<li key={week.week}>
						Week of {formatShortDay(week.week)}: {week.items} done
					</li>
				))}
			</ul>
			<div aria-hidden className="flex flex-col gap-1">
				<div className="flex h-24 items-end gap-0.5">
					{weeks.map((week) => (
						<div
							key={week.week}
							title={`Week of ${formatShortDay(week.week)}: ${week.items}`}
							className="min-w-0 flex-1 rounded-t-sm bg-primary"
							style={{ height: `${(week.items / max) * 100}%` }}
						/>
					))}
				</div>
				{first && last && (
					<div className="flex justify-between text-xs text-muted-foreground">
						<span>{formatShortDay(first.week)}</span>
						<span>{formatShortDay(last.week)}</span>
					</div>
				)}
			</div>
		</div>
	);
}

function Workload({ rows }: { rows: ProjectInsights["workload"] }) {
	if (rows.length === 0) {
		return <p className="text-sm text-muted-foreground">No open work.</p>;
	}
	const max = Math.max(...rows.map((row) => row.items));
	return (
		<ul className="flex flex-col gap-2 rounded-lg border p-3">
			{rows.map((row) => (
				<li
					key={row.assignee?.id ?? "unassigned"}
					className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-sm"
				>
					<span
						className={
							row.assignee ? "truncate" : "truncate text-muted-foreground"
						}
					>
						{row.assignee?.name ?? "Unassigned"}
					</span>
					<span aria-hidden className="h-2 rounded-sm bg-muted">
						<span
							className="block h-full rounded-sm bg-primary"
							style={{ width: `${(row.items / max) * 100}%` }}
						/>
					</span>
					<span className="text-xs text-muted-foreground tabular-nums">
						{row.items} {row.items === 1 ? "item" : "items"} ·{" "}
						{formatShortPoints(row.points)}
					</span>
				</li>
			))}
		</ul>
	);
}
