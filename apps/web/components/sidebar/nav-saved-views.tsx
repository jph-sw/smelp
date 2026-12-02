import {
	Delete02Icon,
	Edit02Icon,
	MoreHorizontal,
	UserGroupIcon,
	ViewIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuButton,
	SidebarMenuItem,
} from "#/components/ui/sidebar";
import { parseBoardSearch } from "#/lib/board-filters";
import { type SavedView, useSavedViewMutations } from "#/lib/data/saved-view";
import { EditSavedViewDialog } from "../saved-view/saved-view-dialog";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "../ui/alert-dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";

// The same view whatever order its params came in.
export function searchKey(search: Record<string, unknown>) {
	const parsed = parseBoardSearch(search);
	return JSON.stringify(
		Object.keys(parsed)
			.sort()
			.filter((key) => parsed[key as keyof typeof parsed] !== undefined)
			.map((key) => [key, parsed[key as keyof typeof parsed]]),
	);
}

function SavedViewItem({
	workspaceId,
	view,
	canShare,
	isActive,
}: {
	workspaceId: string;
	view: SavedView;
	canShare: boolean;
	isActive: boolean;
}) {
	const [editing, setEditing] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const { remove } = useSavedViewMutations(workspaceId);

	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				isActive={isActive}
				render={
					<Link
						to="/$id/projects/$projectId"
						params={{ id: workspaceId, projectId: view.projectId }}
						search={parseBoardSearch(view.search)}
					/>
				}
			>
				<HugeiconsIcon icon={view.shared === 1 ? UserGroupIcon : ViewIcon} />
				<span className="sr-only">
					{view.shared === 1 ? "Shared view: " : "Personal view: "}
				</span>
				<span className="truncate" title={view.name}>
					{view.name}
				</span>
			</SidebarMenuButton>
			{view.canEdit && (
				<>
					<DropdownMenu>
						<DropdownMenuTrigger render={<SidebarMenuAction showOnHover />}>
							<HugeiconsIcon icon={MoreHorizontal} />
							<span className="sr-only">{`More for ${view.name}`}</span>
						</DropdownMenuTrigger>
						<DropdownMenuContent>
							<DropdownMenuItem onSelect={() => setEditing(true)}>
								<HugeiconsIcon icon={Edit02Icon} /> Edit
							</DropdownMenuItem>
							<DropdownMenuItem onSelect={() => setDeleting(true)}>
								<HugeiconsIcon icon={Delete02Icon} /> Delete
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
					<EditSavedViewDialog
						workspaceId={workspaceId}
						view={view}
						canShare={canShare}
						open={editing}
						onOpenChange={setEditing}
					/>
					<AlertDialog
						open={deleting}
						onOpenChange={setDeleting}
						pendingAnnouncement="Deleting view"
					>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Delete "{view.name}"?</AlertDialogTitle>
								<AlertDialogDescription>
									{view.shared === 1
										? "The view leaves the sidebar for everyone in the project. Work items don't change."
										: "The view leaves your sidebar. Work items don't change."}
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel>Cancel</AlertDialogCancel>
								<AlertDialogAction
									variant="destructive"
									// onError already reports the failure.
									action={() =>
										remove.mutateAsync({ id: view.id }).catch(() => {})
									}
								>
									Delete view
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				</>
			)}
		</SidebarMenuItem>
	);
}

/** A project's saved views, listed under it in the sidebar. */
export function NavSavedViews({
	workspaceId,
	views,
	canShare,
	activeViewId,
}: {
	workspaceId: string;
	views: SavedView[];
	canShare: boolean;
	activeViewId: string | undefined;
}) {
	if (views.length === 0) return null;
	// A plain item, not a SidebarMenuItem, so hovering a view doesn't reveal the
	// project's own menu and the other way round.
	return (
		<li>
			<SidebarMenu
				aria-label="Saved views"
				className="ms-3.5 w-auto border-s border-sidebar-border ps-2"
			>
				{views.map((view) => (
					<SavedViewItem
						key={view.id}
						workspaceId={workspaceId}
						view={view}
						canShare={canShare}
						isActive={view.id === activeViewId}
					/>
				))}
			</SidebarMenu>
		</li>
	);
}
