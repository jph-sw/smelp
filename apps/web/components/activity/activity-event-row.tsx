import { ActivitySentence } from "#/components/activity/activity-sentence";
import { Avatar, AvatarFallback, AvatarImage } from "#/components/ui/avatar";
import type { FeedEvent } from "#/lib/data/activity";
import { formatRelativeTime, initials } from "#/lib/utils";

const fullTime = (time: number) =>
	new Intl.DateTimeFormat(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	}).format(time);

/** One event of the workspace activity feed: who, what, and how long ago. */
export function ActivityEventRow({
	event,
	workspaceId,
}: {
	event: FeedEvent;
	workspaceId: string;
}) {
	return (
		<li className="flex items-center gap-3 rounded-md p-2">
			<Avatar size="sm">
				<AvatarImage src={event.actorImage ?? undefined} alt="" />
				<AvatarFallback>{initials(event.actorName)}</AvatarFallback>
			</Avatar>
			<span className="min-w-0 flex-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
				<span className="font-medium text-foreground">
					{event.actorName ?? "Someone"}
				</span>{" "}
				<ActivitySentence event={event} workspaceId={workspaceId} />
			</span>
			<time
				className="shrink-0 text-xs text-muted-foreground"
				dateTime={new Date(event.createdAt).toISOString()}
				title={fullTime(event.createdAt)}
			>
				{formatRelativeTime(event.createdAt)}
			</time>
		</li>
	);
}
