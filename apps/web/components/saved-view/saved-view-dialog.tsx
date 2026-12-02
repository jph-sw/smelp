import { BookmarkAdd01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import type { BoardSearch } from "#/lib/board-filters";
import { type SavedView, useSavedViewMutations } from "#/lib/data/saved-view";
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
import { Switch } from "../ui/switch";

function SavedViewForm({
	initial,
	canShare,
	submitLabel,
	isPending,
	onSubmit,
}: {
	initial: { name: string; shared: boolean };
	canShare: boolean;
	submitLabel: string;
	isPending: boolean;
	onSubmit: (values: { name: string; shared: boolean }) => void;
}) {
	const [name, setName] = useState(initial.name);
	const [shared, setShared] = useState(initial.shared);
	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (name.trim()) onSubmit({ name: name.trim(), shared });
			}}
		>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="saved-view-name">Name</Label>
				<Input
					id="saved-view-name"
					required
					maxLength={60}
					placeholder="Urgent bugs"
					value={name}
					onValueChange={(value) => setName(value)}
				/>
			</div>
			{canShare && (
				<label className="flex items-center justify-between gap-4 text-sm">
					Share with project members
					<Switch
						checked={shared}
						onCheckedChange={(checked) => setShared(checked)}
					/>
				</label>
			)}
			<DialogFooter>
				<Button type="submit" disabled={!name.trim() || isPending}>
					{submitLabel}
				</Button>
			</DialogFooter>
		</form>
	);
}

/** Saves the board's current filters, layout and sort as a view in the sidebar. */
export function SaveViewButton({
	workspaceId,
	projectId,
	search,
	canShare,
}: {
	workspaceId: string;
	projectId: string;
	search: BoardSearch;
	canShare: boolean;
}) {
	const [open, setOpen] = useState(false);
	const { create } = useSavedViewMutations(workspaceId);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger render={<Button variant="ghost" className="shrink-0" />}>
				<HugeiconsIcon icon={BookmarkAdd01Icon} />
				Save view
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Save view</DialogTitle>
				</DialogHeader>
				{/* Mounted fresh on each open, so it starts empty. */}
				{open && (
					<SavedViewForm
						initial={{ name: "", shared: false }}
						canShare={canShare}
						submitLabel="Save view"
						isPending={create.isPending}
						onSubmit={(values) =>
							create.mutate(
								{ projectId, search, ...values },
								{ onSuccess: () => setOpen(false) },
							)
						}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

export function EditSavedViewDialog({
	workspaceId,
	view,
	canShare,
	open,
	onOpenChange,
}: {
	workspaceId: string;
	view: SavedView;
	canShare: boolean;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { update } = useSavedViewMutations(workspaceId);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Edit view</DialogTitle>
				</DialogHeader>
				{open && (
					<SavedViewForm
						initial={{ name: view.name, shared: view.shared === 1 }}
						canShare={canShare}
						submitLabel="Save"
						isPending={update.isPending}
						onSubmit={(values) =>
							update.mutate(
								{ id: view.id, ...values },
								{ onSuccess: () => onOpenChange(false) },
							)
						}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
