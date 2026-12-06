import { BookmarkAdd01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import {
	type SavedSearch,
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
	DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";

function SavedSearchForm({
	initialName,
	canShare,
	submitLabel,
	isPending,
	onSubmit,
}: {
	initialName: string;
	/** Shows the share switch. Left out when only the name changes. */
	canShare?: boolean;
	submitLabel: string;
	isPending: boolean;
	onSubmit: (values: { name: string; shared: boolean }) => void;
}) {
	const [name, setName] = useState(initialName);
	const [shared, setShared] = useState(false);
	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (name.trim()) onSubmit({ name: name.trim(), shared });
			}}
		>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="saved-search-name">Name</Label>
				<Input
					id="saved-search-name"
					required
					maxLength={60}
					placeholder="Open bugs everywhere"
					value={name}
					onValueChange={(value) => setName(value)}
				/>
			</div>
			{canShare && (
				<label className="flex items-center justify-between gap-4 text-sm">
					Share with workspace members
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

/** Saves the query on screen as a search in the sidebar. */
export function SaveSearchButton({
	workspaceId,
	query,
	canShare,
}: {
	workspaceId: string;
	query: string;
	canShare: boolean;
}) {
	const [open, setOpen] = useState(false);
	const { create } = useSavedSearchMutations(workspaceId);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger render={<Button variant="outline" className="shrink-0" />}>
				<HugeiconsIcon icon={BookmarkAdd01Icon} />
				Save search
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Save search</DialogTitle>
					<DialogDescription className="font-mono [overflow-wrap:anywhere]">
						{query}
					</DialogDescription>
				</DialogHeader>
				{/* Mounted fresh on each open, so it starts empty. */}
				{open && (
					<SavedSearchForm
						initialName=""
						canShare={canShare}
						submitLabel="Save search"
						isPending={create.isPending}
						onSubmit={(values) =>
							create.mutate(
								{ query, ...values },
								{ onSuccess: () => setOpen(false) },
							)
						}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

export function RenameSavedSearchDialog({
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
	const { update } = useSavedSearchMutations(workspaceId);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Rename search</DialogTitle>
				</DialogHeader>
				{open && (
					<SavedSearchForm
						initialName={search.name}
						submitLabel="Rename"
						isPending={update.isPending}
						onSubmit={({ name }) =>
							update.mutate(
								{ id: search.id, name },
								{ onSuccess: () => onOpenChange(false) },
							)
						}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
