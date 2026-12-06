import {
	Delete02Icon,
	Edit02Icon,
	LockIcon,
	Mail01Icon,
	MoreHorizontal,
	Search01Icon,
	Share01Icon,
	UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import {
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuButton,
	SidebarMenuItem,
} from "#/components/ui/sidebar";
import { instanceStatusQueryOptions } from "#/lib/data/instance";
import {
	type SavedSearch,
	savedSearchesQueryOptions,
	useSavedSearchMutations,
} from "#/lib/data/saved-search";
import { useWorkspaceAccess } from "#/lib/workspace-viewer";
import { RenameSavedSearchDialog } from "../saved-search/saved-search-dialog";
import { SubscribeDialog } from "../saved-search/subscribe-dialog";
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

function SavedSearchItem({
	workspaceId,
	search,
	canShare,
	canSubscribe,
	isActive,
}: {
	workspaceId: string;
	search: SavedSearch;
	canShare: boolean;
	canSubscribe: boolean;
	isActive: boolean;
}) {
	const [subscribing, setSubscribing] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const { update, remove } = useSavedSearchMutations(workspaceId);
	const shared = search.shared === 1;

	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				isActive={isActive}
				render={
					<Link
						to="/$id/search"
						params={{ id: workspaceId }}
						search={{ q: search.query }}
					/>
				}
			>
				<HugeiconsIcon icon={shared ? UserGroupIcon : Search01Icon} />
				<span className="sr-only">
					{shared ? "Shared search: " : "Personal search: "}
				</span>
				<span className="truncate" title={search.name}>
					{search.name}
				</span>
			</SidebarMenuButton>
			{(search.canEdit || canSubscribe) && (
				<DropdownMenu>
					<DropdownMenuTrigger render={<SidebarMenuAction showOnHover />}>
						<HugeiconsIcon icon={MoreHorizontal} />
						<span className="sr-only">{`More for ${search.name}`}</span>
					</DropdownMenuTrigger>
					<DropdownMenuContent>
						{canSubscribe && (
							<DropdownMenuItem onSelect={() => setSubscribing(true)}>
								<HugeiconsIcon icon={Mail01Icon} />
								{search.subscription ? "Subscription" : "Subscribe"}
							</DropdownMenuItem>
						)}
						{search.canEdit && (
							<>
								<DropdownMenuItem onSelect={() => setRenaming(true)}>
									<HugeiconsIcon icon={Edit02Icon} /> Rename
								</DropdownMenuItem>
								{(shared || canShare) && (
									<DropdownMenuItem
										onSelect={() =>
											update.mutate({ id: search.id, shared: !shared })
										}
									>
										<HugeiconsIcon icon={shared ? LockIcon : Share01Icon} />
										{shared ? "Stop sharing" : "Share with workspace"}
									</DropdownMenuItem>
								)}
								<DropdownMenuItem onSelect={() => setDeleting(true)}>
									<HugeiconsIcon icon={Delete02Icon} /> Delete
								</DropdownMenuItem>
							</>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			{canSubscribe && (
				<SubscribeDialog
					workspaceId={workspaceId}
					search={search}
					open={subscribing}
					onOpenChange={setSubscribing}
				/>
			)}
			{search.canEdit && (
				<>
					<RenameSavedSearchDialog
						workspaceId={workspaceId}
						search={search}
						open={renaming}
						onOpenChange={setRenaming}
					/>
					<AlertDialog
						open={deleting}
						onOpenChange={setDeleting}
						pendingAnnouncement="Deleting search"
					>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Delete "{search.name}"?</AlertDialogTitle>
								<AlertDialogDescription>
									{shared
										? "The search leaves the sidebar for everyone in the workspace. Work items don't change."
										: "The search leaves your sidebar. Work items don't change."}
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel>Cancel</AlertDialogCancel>
								<AlertDialogAction
									variant="destructive"
									// onError already reports the failure.
									action={() =>
										remove.mutateAsync({ id: search.id }).catch(() => {})
									}
								>
									Delete search
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				</>
			)}
		</SidebarMenuItem>
	);
}

/** The workspace's saved searches: the viewer's own and every shared one. */
export function NavSavedSearches({ workspaceId }: { workspaceId: string }) {
	const { viewer, canWrite } = useWorkspaceAccess();
	// Someone reading from outside has no searches to keep.
	const { data: searches = [] } = useQuery({
		...savedSearchesQueryOptions({ workspaceId }),
		enabled: viewer.mode !== "public",
	});
	const { data: status } = useQuery(instanceStatusQueryOptions);
	const location = useLocation();
	if (searches.length === 0) return null;

	const onSearchPage =
		location.pathname.replace(/\/$/, "") === `/${workspaceId}/search`;
	const openQuery = (location.search as { q?: unknown }).q;
	// Two searches with the same query both open the same page; the first is it.
	const activeId = onSearchPage
		? searches.find((search) => search.query === openQuery)?.id
		: undefined;

	return (
		<SidebarGroup>
			<SidebarGroupLabel>Saved searches</SidebarGroupLabel>
			<SidebarGroupContent>
				<SidebarMenu aria-label="Saved searches">
					{searches.map((search) => (
						<SavedSearchItem
							key={search.id}
							workspaceId={workspaceId}
							search={search}
							canShare={canWrite}
							canSubscribe={status?.emailEnabled === true}
							isActive={search.id === activeId}
						/>
					))}
				</SidebarMenu>
			</SidebarGroupContent>
		</SidebarGroup>
	);
}
