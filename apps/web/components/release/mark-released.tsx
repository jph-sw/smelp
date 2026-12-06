import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { invalidateItemPages } from "#/lib/data/issue";
import {
	invalidateReleases,
	markReleased,
	type Release,
	releaseQueryOptions,
	releasesQueryOptions,
} from "#/lib/data/release";
import { localDay } from "#/lib/due-date";
import { toastError } from "#/lib/errors";
import { Button } from "../ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";

const LEAVE = "leave";

type Pending = { release: Release; open: number };

/**
 * Marks a release released. When it still has work items that aren't completed
 * or cancelled, it first asks whether to move them to another unreleased release
 * or leave them. Render `dialog` once, and call `start` from a menu or button.
 */
export function useMarkReleased(projectId: string) {
	const queryClient = useQueryClient();
	const [pending, setPending] = useState<Pending | null>(null);
	const [target, setTarget] = useState(LEAVE);
	const { data: releases = [] } = useQuery(releasesQueryOptions({ projectId }));

	const mutation = useMutation({
		mutationFn: ({
			release,
			moveOpenTo,
		}: {
			release: Release;
			moveOpenTo?: string;
		}) =>
			markReleased({
				id: release.id,
				// An open date becomes the viewer's today, not the server's.
				releaseDate: release.releaseDate ? undefined : localDay(),
				moveOpenTo,
			}),
		onSuccess: () => setPending(null),
		onError: (e) => toastError(e, "Couldn't mark the release released."),
		onSettled: (_data, _error, { moveOpenTo }) =>
			Promise.all([
				invalidateReleases(queryClient, projectId),
				moveOpenTo &&
					queryClient.invalidateQueries({ queryKey: ["issues", projectId] }),
				moveOpenTo && invalidateItemPages(queryClient),
			]),
	});

	const start = async (release: Release) => {
		try {
			const { progress } = await queryClient.fetchQuery({
				...releaseQueryOptions({ id: release.id }),
				staleTime: 0,
			});
			const open = progress.total - progress.done - progress.cancelled;
			if (open === 0) {
				mutation.mutate({ release });
				return;
			}
			setTarget(LEAVE);
			setPending({ release, open });
		} catch (e) {
			toastError(e, "Couldn't mark the release released.");
		}
	};

	const targets = releases.filter(
		(r) => r.status === "unreleased" && r.id !== pending?.release.id,
	);
	const items = [
		{
			label: pending ? `Leave them in ${pending.release.name}` : "",
			value: LEAVE,
		},
		...targets.map((r) => ({ label: `Move them to ${r.name}`, value: r.id })),
	];

	const dialog = (
		<Dialog
			open={pending !== null}
			onOpenChange={(open) => !open && setPending(null)}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Release {pending?.release.name}?</DialogTitle>
					<DialogDescription>
						{pending?.open === 1
							? "1 work item with this fix release isn't completed yet."
							: `${pending?.open} work items with this fix release aren't completed yet.`}
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-1.5">
					<Label id="mark-released-open-items">Open work items</Label>
					<Select
						items={items}
						value={target}
						onValueChange={(next) => next != null && setTarget(next)}
					>
						<SelectTrigger aria-labelledby="mark-released-open-items">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{items.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{targets.length === 0 && (
						<p className="text-xs text-muted-foreground">
							There's no other unreleased release to move them to.
						</p>
					)}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={() => setPending(null)}>
						Cancel
					</Button>
					<Button
						disabled={mutation.isPending}
						onClick={() =>
							pending &&
							mutation.mutate({
								release: pending.release,
								moveOpenTo: target === LEAVE ? undefined : target,
							})
						}
					>
						Mark released
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);

	return { start, dialog, isPending: mutation.isPending };
}
