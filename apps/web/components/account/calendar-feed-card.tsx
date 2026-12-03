import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ConfirmButton } from "#/components/confirm-button";
import { CopyLink } from "#/components/copy-link";
import { Button } from "#/components/ui/button";
import { toast } from "#/components/ui/toast";
import {
	calendarFeedQueryOptions,
	createCalendarFeed,
	removeCalendarFeed,
} from "#/lib/data/calendar-feed";
import { toastError } from "#/lib/errors";
import { formatDate } from "#/lib/utils";
import { SettingsSection } from "./settings-section";

export function CalendarFeedCard() {
	const queryClient = useQueryClient();
	const { data: feed, isPending: isLoading } = useQuery(
		calendarFeedQueryOptions,
	);
	const [newUrl, setNewUrl] = useState<string | null>(null);

	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: calendarFeedQueryOptions.queryKey,
		});

	const { mutate: create, isPending: isCreating } = useMutation({
		mutationFn: createCalendarFeed,
		onSuccess: (created) => setNewUrl(created.url),
		onError: (e) => toastError(e),
		onSettled: refresh,
	});

	const { mutate: remove, isPending: isRemoving } = useMutation({
		mutationFn: removeCalendarFeed,
		onSuccess: () => {
			setNewUrl(null);
			toast({ type: "success", description: "Calendar address turned off." });
		},
		onError: (e) => toastError(e),
		onSettled: refresh,
	});

	return (
		<SettingsSection
			title="Calendar feed"
			description="Subscribe from a calendar app to see the due dates of items assigned to you or that you watch, and the cycles of your projects."
			className="space-y-4"
		>
			{newUrl && (
				<CopyLink
					title="Your calendar address"
					hint="Add it as a subscription in your calendar app. Anyone with it can see these dates, and it won't be shown again, so copy it now."
					link={newUrl}
					copiedMessage="Address copied."
				/>
			)}
			{!isLoading &&
				(feed ? (
					<div className="flex items-center gap-3">
						<p className="text-sm text-muted-foreground">
							Address created {formatDate(feed.createdAt)}.
						</p>
						<div className="ml-auto flex gap-1">
							<ConfirmButton
								buttonLabel="Regenerate"
								title="Regenerate the calendar address?"
								description="Calendar apps using the current address stop getting updates right away. You'll get a new address to add instead."
								confirmLabel="Regenerate address"
								disabled={isCreating}
								onConfirm={() => create()}
							/>
							<ConfirmButton
								buttonLabel="Turn off"
								title="Turn off the calendar feed?"
								description="Calendar apps using the address stop getting updates right away."
								confirmLabel="Turn off"
								disabled={isRemoving}
								onConfirm={() => remove()}
							/>
						</div>
					</div>
				) : (
					<Button disabled={isCreating} onClick={() => create()}>
						Create calendar address
					</Button>
				))}
		</SettingsSection>
	);
}
