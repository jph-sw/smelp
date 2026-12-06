import { useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ActivityEventRow } from "#/components/activity/activity-event-row";
import { Button } from "#/components/ui/button";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	type FeedEvent,
	workspaceActivityQueryOptions,
} from "#/lib/data/activity";
import { toastError } from "#/lib/errors";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/workspace/activity",
)({
	component: RouteComponent,
	loader: ({ context: { queryClient }, params: { id } }) =>
		queryClient.ensureInfiniteQueryData(
			workspaceActivityQueryOptions({ workspaceId: id }),
		),
});

const dayKey = (time: number) => new Date(time).toDateString();

function dayLabel(time: number) {
	const today = new Date();
	const yesterday = new Date(today);
	yesterday.setDate(today.getDate() - 1);
	if (dayKey(time) === today.toDateString()) return "Today";
	if (dayKey(time) === yesterday.toDateString()) return "Yesterday";
	return new Intl.DateTimeFormat(undefined, {
		weekday: "long",
		day: "numeric",
		month: "long",
		year:
			new Date(time).getFullYear() === today.getFullYear()
				? undefined
				: "numeric",
	}).format(time);
}

function groupByDay(events: FeedEvent[]) {
	const days: { key: string; label: string; events: FeedEvent[] }[] = [];
	for (const event of events) {
		const key = dayKey(event.createdAt);
		const day = days.at(-1);
		if (day?.key === key) day.events.push(event);
		else days.push({ key, label: dayLabel(event.createdAt), events: [event] });
	}
	return days;
}

function RouteComponent() {
	usePageTitle("Activity");
	const { id: workspaceId } = Route.useParams();
	const { data, fetchNextPage, hasNextPage, isFetchingNextPage } =
		useSuspenseInfiniteQuery(workspaceActivityQueryOptions({ workspaceId }));

	const events = data.pages.flatMap((page) => page.events);
	const days = groupByDay(events);

	return (
		<div className="flex flex-col gap-8">
			{events.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					Nothing has happened here yet that you can see.
				</p>
			) : (
				days.map((day) => (
					<section key={day.key} className="space-y-1" aria-label={day.label}>
						<h2 className="text-xs font-medium text-muted-foreground">
							{day.label}
						</h2>
						<ol>
							{day.events.map((event) => (
								<ActivityEventRow
									key={event.id}
									event={event}
									workspaceId={workspaceId}
								/>
							))}
						</ol>
					</section>
				))
			)}
			{hasNextPage && (
				<Button
					variant="outline"
					disabled={isFetchingNextPage}
					onClick={() =>
						fetchNextPage({ throwOnError: true }).catch((e) => toastError(e))
					}
				>
					{isFetchingNextPage ? "Loading…" : "Load more"}
				</Button>
			)}
		</div>
	);
}
