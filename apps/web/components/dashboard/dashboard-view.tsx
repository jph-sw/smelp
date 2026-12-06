import {
	Copy01Icon,
	Delete02Icon,
	Edit02Icon,
	HomeIcon,
	LockIcon,
	MoreHorizontal,
	PlusSignIcon,
	Share01Icon,
	Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { DashboardGrid } from "#/components/dashboard/dashboard-grid";
import { DashboardNameDialog } from "#/components/dashboard/dashboard-name-dialog";
import {
	GadgetDialog,
	newGadgetDraft,
} from "#/components/dashboard/gadget-dialog";
import { GADGET_TYPES } from "#/components/dashboard/gadgets";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { toast } from "#/components/ui/toast";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	dashboardHomeQueryOptions,
	dashboardQueryOptions,
	useDashboardMutations,
	useGadgetMutations,
} from "#/lib/data/dashboard";
import { useWorkspaceAccess } from "#/lib/workspace-viewer";

/**
 * A dashboard with its controls, on its own page or as someone's workspace
 * home. `aside` goes under the title, like the home page's way back to the
 * regular workspace page.
 */
export function DashboardView({
	workspaceId,
	dashboardId,
	editing: editRequested,
	onEditingChange,
	aside,
}: {
	workspaceId: string;
	dashboardId: string;
	editing: boolean;
	onEditingChange: (on: boolean) => void;
	aside?: ReactNode;
}) {
	const goTo = useNavigate();
	const { viewer, canWrite } = useWorkspaceAccess();
	const isOutside = viewer.mode === "public";
	const { data: dashboard } = useSuspenseQuery(
		dashboardQueryOptions({ id: dashboardId }),
	);
	const { data: home } = useQuery({
		...dashboardHomeQueryOptions({ workspaceId }),
		enabled: !isOutside,
	});
	usePageTitle(dashboard.name);
	const { update, remove, duplicate, setHome } =
		useDashboardMutations(workspaceId);
	const { add } = useGadgetMutations(dashboardId);
	const [adding, setAdding] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const editing = dashboard.canEdit && editRequested;
	const firstType = GADGET_TYPES[0];
	const shared = dashboard.shared === 1;
	const isOwner = viewer.user?.id === dashboard.userId;
	const isMyHome =
		home?.source === "personal" && home.dashboard?.id === dashboard.id;

	const duplicateIt = () =>
		duplicate.mutate(
			{ id: dashboard.id },
			{
				onSuccess: (copy) => {
					toast({
						type: "success",
						description: `Made "${copy.name}", a private copy.`,
					});
					goTo({
						to: "/$id/dashboards/$dashboardId",
						params: { id: workspaceId, dashboardId: copy.id },
					});
				},
			},
		);

	return (
		<div className="w-full min-w-0 space-y-4 p-4 sm:p-6">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0 space-y-1">
					<h1 className="text-xl font-medium [overflow-wrap:anywhere]">
						{dashboard.name}
					</h1>
					{!isOutside && (
						<p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
							<HugeiconsIcon
								icon={shared ? Share01Icon : LockIcon}
								className="size-3.5"
								aria-hidden
							/>
							{shared ? "Shared with the workspace" : "Private"}
							{isMyHome && <span>· Your home page</span>}
						</p>
					)}
					{aside}
				</div>
				{!isOutside && (
					<div className="flex flex-wrap items-center gap-2">
						{editing && (
							<Button variant="outline" onClick={() => setAdding(true)}>
								<HugeiconsIcon icon={PlusSignIcon} />
								Add gadget
							</Button>
						)}
						{dashboard.canEdit && (
							<Button
								variant={editing ? "default" : "outline"}
								onClick={() => onEditingChange(!editing)}
							>
								<HugeiconsIcon icon={editing ? Tick02Icon : Edit02Icon} />
								{editing ? "Done" : "Edit"}
							</Button>
						)}
						<DropdownMenu>
							<DropdownMenuTrigger
								render={<Button variant="ghost" size="icon" />}
							>
								<HugeiconsIcon icon={MoreHorizontal} />
								<span className="sr-only">More for this dashboard</span>
							</DropdownMenuTrigger>
							<DropdownMenuContent>
								<DropdownMenuItem
									onSelect={() =>
										setHome.mutate(
											isMyHome ? "default" : { dashboardId: dashboard.id },
										)
									}
								>
									<HugeiconsIcon icon={HomeIcon} />
									{isMyHome ? "Stop opening as my home" : "Open as my home"}
								</DropdownMenuItem>
								<DropdownMenuItem onSelect={duplicateIt}>
									<HugeiconsIcon icon={Copy01Icon} /> Duplicate
								</DropdownMenuItem>
								{dashboard.canEdit && (
									<>
										<DropdownMenuSeparator />
										<DropdownMenuItem onSelect={() => setRenaming(true)}>
											<HugeiconsIcon icon={Edit02Icon} /> Rename
										</DropdownMenuItem>
										{(shared || (isOwner && canWrite)) && (
											<DropdownMenuItem
												onSelect={() =>
													update.mutate({ id: dashboard.id, shared: !shared })
												}
											>
												<HugeiconsIcon icon={shared ? LockIcon : Share01Icon} />
												{shared ? "Make private" : "Share with workspace"}
											</DropdownMenuItem>
										)}
										<DropdownMenuItem onSelect={() => setDeleting(true)}>
											<HugeiconsIcon icon={Delete02Icon} /> Delete
										</DropdownMenuItem>
									</>
								)}
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				)}
			</div>
			{dashboard.gadgets.length === 0 ? (
				<div className="flex flex-col items-start gap-3 rounded-md border border-dashed p-6 text-sm text-muted-foreground">
					<p>
						{dashboard.canEdit
							? "This dashboard has no gadgets yet. Add one to list the work items a search finds."
							: "This dashboard has no gadgets yet."}
					</p>
					{dashboard.canEdit && !editing && (
						<Button variant="outline" onClick={() => setAdding(true)}>
							<HugeiconsIcon icon={PlusSignIcon} />
							Add gadget
						</Button>
					)}
				</div>
			) : (
				<DashboardGrid
					workspaceId={workspaceId}
					dashboard={dashboard}
					editing={editing}
				/>
			)}
			{!dashboard.canEdit && (
				<p className="text-xs text-muted-foreground">
					{isOutside
						? "Each gadget shows this workspace's public projects."
						: "Each gadget shows what you can read. Duplicate it to make your own version."}{" "}
					<Link
						to="/$id/dashboards"
						params={{ id: workspaceId }}
						className="underline underline-offset-3"
					>
						All dashboards
					</Link>
				</p>
			)}
			{dashboard.canEdit && firstType && (
				<GadgetDialog
					workspaceId={workspaceId}
					open={adding}
					onOpenChange={setAdding}
					title="Add gadget"
					initial={newGadgetDraft(firstType)}
					canChangeType
					submitLabel="Add gadget"
					isPending={add.isPending}
					onSubmit={(draft) =>
						add.mutate(draft, {
							onSuccess: () => {
								setAdding(false);
								onEditingChange(true);
							},
						})
					}
				/>
			)}
			{dashboard.canEdit && (
				<>
					<DashboardNameDialog
						open={renaming}
						onOpenChange={setRenaming}
						title="Rename dashboard"
						initialName={dashboard.name}
						submitLabel="Rename"
						isPending={update.isPending}
						onSubmit={(name) =>
							update.mutate(
								{ id: dashboard.id, name },
								{ onSuccess: () => setRenaming(false) },
							)
						}
					/>
					<AlertDialog
						open={deleting}
						onOpenChange={setDeleting}
						pendingAnnouncement="Deleting dashboard"
					>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Delete "{dashboard.name}"?</AlertDialogTitle>
								<AlertDialogDescription>
									The dashboard and its gadgets go. Work items don't change.
									{shared && " Everyone it's shared with loses it too."}
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel>Cancel</AlertDialogCancel>
								<AlertDialogAction
									variant="destructive"
									action={() =>
										remove
											.mutateAsync({ id: dashboard.id })
											.then(() =>
												goTo({
													to: "/$id/dashboards",
													params: { id: workspaceId },
												}),
											)
											// onError already reports the failure.
											.catch(() => {})
									}
								>
									Delete dashboard
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				</>
			)}
		</div>
	);
}
