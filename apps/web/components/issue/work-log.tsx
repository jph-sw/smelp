import {
	Delete02Icon,
	PencilEdit01Icon,
	PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
	createWorkLog,
	deleteWorkLog,
	updateWorkLog,
	workLogsQueryOptions,
} from "#/lib/data/issue";
import { localDay } from "#/lib/due-date";
import { toastError } from "#/lib/errors";
import { formatMinutes, parseDuration } from "#/lib/work-time";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Timestamp } from "./comment-item";
import { PropertyRow, REVEAL_ON_ROW_HOVER } from "./property-group";

export type WorkLogEntry = Awaited<
	ReturnType<NonNullable<ReturnType<typeof workLogsQueryOptions>["queryFn"]>>
>[number];

const dayFormat = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeZone: "UTC",
});

export const formatLogDay = (day: string) =>
	dayFormat.format(new Date(`${day}T00:00:00Z`));

export const totalMinutes = (entries: { minutes: number }[]) =>
	entries.reduce((sum, entry) => sum + entry.minutes, 0);

function useRefreshWorkLogs(issueId: string) {
	const queryClient = useQueryClient();
	return () =>
		queryClient.invalidateQueries({
			queryKey: workLogsQueryOptions({ issueId }).queryKey,
		});
}

/** Logs new time on an item, or edits one entry of it. */
export function WorkLogDialog({
	issueId,
	entry,
	open,
	onOpenChange,
}: {
	issueId: string;
	entry?: WorkLogEntry;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{entry ? "Edit logged time" : "Log time"}</DialogTitle>
					<DialogDescription>Record time spent on {issueId}.</DialogDescription>
				</DialogHeader>
				<WorkLogForm
					issueId={issueId}
					entry={entry}
					onDone={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

// Mounted with each opening, so it starts from the entry, or empty on today.
function WorkLogForm({
	issueId,
	entry,
	onDone,
}: {
	issueId: string;
	entry?: WorkLogEntry;
	onDone: () => void;
}) {
	const refresh = useRefreshWorkLogs(issueId);
	const [spent, setSpent] = useState(() =>
		entry ? formatMinutes(entry.minutes) : "",
	);
	const [day, setDay] = useState(() => entry?.day ?? localDay());
	const [note, setNote] = useState(entry?.note ?? "");
	const [submitted, setSubmitted] = useState(false);
	const minutes = parseDuration(spent);

	const done = async () => {
		onDone();
		await refresh();
	};
	const { mutate: add, isPending: isAdding } = useMutation({
		mutationFn: createWorkLog,
		onSuccess: done,
		onError: (e) => toastError(e, "Couldn't log the time."),
	});
	const { mutate: save, isPending: isSaving } = useMutation({
		mutationFn: updateWorkLog,
		onSuccess: done,
		onError: (e) => toastError(e, "Couldn't save the time."),
	});
	const isPending = isAdding || isSaving;

	return (
		<form
			className="flex flex-col gap-4"
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				setSubmitted(true);
				if (minutes === null || !day || isPending) return;
				if (entry) save({ id: entry.id, minutes, day, note });
				else add({ issueId, minutes, day, note });
			}}
		>
			<Field invalid={submitted && minutes === null}>
				<FieldLabel>Time spent</FieldLabel>
				<Input
					autoFocus
					placeholder="1h 30m"
					autoComplete="off"
					value={spent}
					onValueChange={(value) => setSpent(value)}
				/>
				<FieldDescription>
					Like 1h 30m, 1.5h or 45m. A day is 8h.
				</FieldDescription>
				{submitted && minutes === null && (
					<FieldError>Enter a duration, like 1h 30m.</FieldError>
				)}
			</Field>
			<Field invalid={submitted && !day}>
				<FieldLabel>Day</FieldLabel>
				<Input
					type="date"
					value={day}
					onValueChange={(value) => setDay(value)}
				/>
				{submitted && !day && (
					<FieldError>Pick the day the work was done.</FieldError>
				)}
			</Field>
			<Field>
				<FieldLabel>Note</FieldLabel>
				<Textarea
					placeholder="What you worked on (optional)"
					maxLength={2000}
					value={note}
					onValueChange={(value) => setNote(value)}
				/>
			</Field>
			<DialogFooter>
				<Button type="submit" disabled={isPending}>
					{entry ? "Save" : "Log time"}
				</Button>
			</DialogFooter>
		</form>
	);
}

/** The sidebar row: the item's total logged time, and a way to log more. */
export function TimeProperty({
	issueId,
	canWrite,
}: {
	issueId: string;
	canWrite: boolean;
}) {
	const { data: entries = [] } = useQuery(workLogsQueryOptions({ issueId }));
	const [open, setOpen] = useState(false);
	const total = totalMinutes(entries);

	return (
		<PropertyRow label="Time">
			<span
				className={
					total === 0 ? "px-2 text-muted-foreground" : "px-2 tabular-nums"
				}
			>
				{total === 0 ? "None logged" : formatMinutes(total)}
			</span>
			{canWrite && (
				<>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Log time"
						className={`ml-auto text-muted-foreground ${REVEAL_ON_ROW_HOVER}`}
						onClick={() => setOpen(true)}
					>
						<HugeiconsIcon icon={PlusSignIcon} />
					</Button>
					<WorkLogDialog issueId={issueId} open={open} onOpenChange={setOpen} />
				</>
			)}
		</PropertyRow>
	);
}

function RemoveWorkLogButton({
	onRemove,
}: {
	onRemove: () => Promise<unknown>;
}) {
	return (
		<AlertDialog pendingAnnouncement="Removing logged time">
			<AlertDialogTrigger
				aria-label="Remove logged time"
				render={<Button variant="ghost" size="icon-sm" />}
			>
				<HugeiconsIcon icon={Delete02Icon} />
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove this logged time?</AlertDialogTitle>
					<AlertDialogDescription>
						This action cannot be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						// onError already reports the failure.
						action={() => onRemove().catch(() => {})}
					>
						Remove
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/** One entry in the item's activity, with edit and remove for whoever may change it. */
export function WorkLogItem({
	issueId,
	entry,
	canChange,
}: {
	issueId: string;
	entry: WorkLogEntry;
	canChange: boolean;
}) {
	const refresh = useRefreshWorkLogs(issueId);
	const [editing, setEditing] = useState(false);
	const { mutateAsync: remove } = useMutation({
		mutationFn: deleteWorkLog,
		onSuccess: refresh,
		onError: (e) => toastError(e, "Couldn't remove the logged time."),
	});

	return (
		<li className="flex items-start justify-between gap-3 text-xs">
			<div className="min-w-0 space-y-0.5">
				<p className="text-muted-foreground [overflow-wrap:anywhere]">
					<span className="font-medium text-foreground">
						{entry.userName ?? "A former member"}
					</span>{" "}
					logged{" "}
					<span className="font-medium text-foreground tabular-nums">
						{formatMinutes(entry.minutes)}
					</span>{" "}
					on {formatLogDay(entry.day)}
				</p>
				{entry.note && (
					<p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
						{entry.note}
					</p>
				)}
			</div>
			<div className="flex shrink-0 items-center gap-1">
				{canChange && (
					<>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label="Edit logged time"
							onClick={() => setEditing(true)}
						>
							<HugeiconsIcon icon={PencilEdit01Icon} />
						</Button>
						<RemoveWorkLogButton onRemove={() => remove({ id: entry.id })} />
						<WorkLogDialog
							issueId={issueId}
							entry={entry}
							open={editing}
							onOpenChange={setEditing}
						/>
					</>
				)}
				<Timestamp time={entry.createdAt} />
			</div>
		</li>
	);
}
