import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useState } from "react";
import {
	createRelease,
	invalidateReleases,
	type Release,
	updateRelease,
} from "#/lib/data/release";
import { toastError } from "#/lib/errors";
import { Button } from "../ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";

// Creates a release, or edits the one it is given. Without a trigger, the caller
// opens it through open and onOpenChange.
export function ReleaseDialog({
	projectId,
	existing,
	trigger,
	open: controlledOpen,
	onOpenChange,
}: {
	projectId: string;
	existing?: Release;
	trigger?: ReactElement<Record<string, unknown>>;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const [ownOpen, setOwnOpen] = useState(false);
	const open = controlledOpen ?? ownOpen;
	const setOpen = (next: boolean) => {
		setOwnOpen(next);
		onOpenChange?.(next);
	};
	const [name, setName] = useState(existing?.name ?? "");
	const [description, setDescription] = useState(existing?.description ?? "");
	const [startDate, setStartDate] = useState(existing?.startDate ?? "");
	const [releaseDate, setReleaseDate] = useState(existing?.releaseDate ?? "");
	const backwards = Boolean(
		startDate && releaseDate && startDate > releaseDate,
	);

	const reset = () => {
		setName(existing?.name ?? "");
		setDescription(existing?.description ?? "");
		setStartDate(existing?.startDate ?? "");
		setReleaseDate(existing?.releaseDate ?? "");
	};

	const { mutate, isPending } = useMutation({
		mutationFn: () => {
			const fields = {
				name: name.trim(),
				description,
				startDate: startDate || null,
				releaseDate: releaseDate || null,
			};
			return existing
				? updateRelease({ id: existing.id, ...fields })
				: createRelease({ projectId, ...fields });
		},
		onSuccess: () => {
			setOpen(false);
			if (!existing) reset();
		},
		onError: (e) => toastError(e, "Couldn't save the release."),
		onSettled: () => invalidateReleases(queryClient, projectId),
	});

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				// Opening starts from what is saved, not from an edit that was cancelled.
				if (next && existing) reset();
				setOpen(next);
			}}
		>
			{trigger && <DialogTrigger render={trigger} />}
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{existing ? "Edit release" : "New release"}</DialogTitle>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (name.trim() && !backwards) mutate();
					}}
				>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="release-name">Name</Label>
						<Input
							id="release-name"
							required
							maxLength={80}
							placeholder="2.4"
							value={name}
							onValueChange={(value) => setName(value)}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="release-description">Description</Label>
						<Textarea
							id="release-description"
							maxLength={2000}
							value={description}
							onValueChange={(value) => setDescription(value)}
						/>
					</div>
					<div className="grid gap-4 sm:grid-cols-2">
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="release-start-date">Start date</Label>
							<Input
								id="release-start-date"
								type="date"
								value={startDate}
								onValueChange={(value) => setStartDate(value)}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="release-date">Release date</Label>
							<Input
								id="release-date"
								type="date"
								value={releaseDate}
								aria-invalid={backwards || undefined}
								aria-describedby={backwards ? "release-date-error" : undefined}
								onValueChange={(value) => setReleaseDate(value)}
							/>
						</div>
					</div>
					{backwards && (
						<p id="release-date-error" className="text-sm text-destructive">
							The start date must be on or before the release date.
						</p>
					)}
					<DialogFooter>
						<Button
							type="submit"
							disabled={!name.trim() || backwards || isPending}
						>
							{existing ? "Save release" : "Create release"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
