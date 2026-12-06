import { useState } from "react";
import {
	browserTimeZone,
	Choice,
	HOURS,
	WEEKDAYS,
} from "#/components/account/email-digest-card";
import {
	type SavedSearch,
	type SavedSearchSubscription,
	useSavedSearchMutations,
} from "#/lib/data/saved-search";
import { Button } from "../ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";

type Schedule = Omit<SavedSearchSubscription, "timeZone">;

const FREQUENCIES: { label: string; value: Schedule["frequency"] }[] = [
	{ label: "Daily", value: "daily" },
	{ label: "Weekly", value: "weekly" },
];

const NEW_SUBSCRIPTION: Schedule = {
	frequency: "weekly",
	weekday: 1,
	hour: 9,
	onlyWithResults: false,
};

function SubscribeForm({
	workspaceId,
	search,
	onDone,
}: {
	workspaceId: string;
	search: SavedSearch;
	onDone: () => void;
}) {
	const { subscribe, unsubscribe } = useSavedSearchMutations(workspaceId);
	const current = search.subscription;
	const [schedule, setSchedule] = useState<Schedule>(
		current ?? NEW_SUBSCRIPTION,
	);
	const change = (changes: Partial<Schedule>) =>
		setSchedule((before) => ({ ...before, ...changes }));
	const busy = subscribe.isPending || unsubscribe.isPending;

	return (
		<form
			className="flex flex-col gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				subscribe.mutate(
					{ id: search.id, ...schedule, timeZone: browserTimeZone() },
					{ onSuccess: onDone },
				);
			}}
		>
			<Choice
				label="Send"
				items={FREQUENCIES}
				value={schedule.frequency}
				disabled={busy}
				onChange={(next) =>
					change({ frequency: next as Schedule["frequency"] })
				}
			/>
			{schedule.frequency === "weekly" && (
				<Choice
					label="Day"
					items={WEEKDAYS}
					value={String(schedule.weekday)}
					disabled={busy}
					onChange={(next) => change({ weekday: Number(next) })}
				/>
			)}
			<Choice
				label="Time"
				items={HOURS}
				value={String(schedule.hour)}
				disabled={busy}
				onChange={(next) => change({ hour: Number(next) })}
			/>
			<div className="flex items-center justify-between gap-4 text-sm">
				<span aria-hidden="true">Only when there are results</span>
				<Switch
					aria-label="Only when there are results"
					checked={schedule.onlyWithResults}
					disabled={busy}
					onCheckedChange={(onlyWithResults) => change({ onlyWithResults })}
				/>
			</div>
			<p className="text-xs text-muted-foreground">
				Times are in {browserTimeZone()}. The email lists up to 50 items you can
				read.
			</p>
			<DialogFooter>
				{current && (
					<Button
						type="button"
						variant="outline"
						disabled={busy}
						onClick={() =>
							unsubscribe.mutate({ id: search.id }, { onSuccess: onDone })
						}
					>
						Unsubscribe
					</Button>
				)}
				<Button type="submit" disabled={busy}>
					{current ? "Save" : "Subscribe"}
				</Button>
			</DialogFooter>
		</form>
	);
}

/** Emails the viewer a saved search's results on a schedule they pick. */
export function SubscribeDialog({
	workspaceId,
	search,
	open,
	onOpenChange,
}: {
	workspaceId: string;
	search: SavedSearch;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Subscribe to "{search.name}"</DialogTitle>
					<DialogDescription>
						Get this search's results by email.
					</DialogDescription>
				</DialogHeader>
				{/* Mounted fresh on each open, so it starts from the saved schedule. */}
				{open && (
					<SubscribeForm
						workspaceId={workspaceId}
						search={search}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
