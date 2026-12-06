import {
	Delete02Icon,
	Edit02Icon,
	MoreHorizontal,
	PlusSignIcon,
	Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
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
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	dashboardQueryOptions,
	useDashboardMutations,
	useGadgetMutations,
} from "#/lib/data/dashboard";
import { requireMemberViewer } from "#/lib/workspace-viewer";

type DashboardSearch = { edit?: true };

export const Route = createFileRoute(
	"/(workspace)/$id/dashboards/$dashboardId",
)({
	component: RouteComponent,
	validateSearch: (search: Record<string, unknown>): DashboardSearch =>
		search.edit === true || search.edit === "true" ? { edit: true } : {},
	beforeLoad: ({ context: { viewer }, params: { id }, location }) =>
		requireMemberViewer(viewer, id, location.href),
	loader: ({ context: { queryClient }, params: { dashboardId } }) =>
		queryClient.ensureQueryData(dashboardQueryOptions({ id: dashboardId })),
});

function RouteComponent() {
	const { id: workspaceId, dashboardId } = Route.useParams();
	const { edit } = Route.useSearch();
	const navigate = Route.useNavigate();
	const goTo = useNavigate();
	const { data: dashboard } = useSuspenseQuery(
		dashboardQueryOptions({ id: dashboardId }),
	);
	usePageTitle(dashboard.name);
	const { update, remove } = useDashboardMutations(workspaceId);
	const { add } = useGadgetMutations(dashboardId);
	const [adding, setAdding] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const editing = dashboard.canEdit && edit === true;
	const setEditing = (on: boolean) =>
		navigate({ search: on ? { edit: true } : {}, replace: true });
	const firstType = GADGET_TYPES[0];

	return (
		<div className="w-full min-w-0 space-y-4 p-4 sm:p-6">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h1 className="min-w-0 text-xl font-medium [overflow-wrap:anywhere]">
					{dashboard.name}
				</h1>
				{dashboard.canEdit && (
					<div className="flex flex-wrap items-center gap-2">
						{editing && (
							<Button variant="outline" onClick={() => setAdding(true)}>
								<HugeiconsIcon icon={PlusSignIcon} />
								Add gadget
							</Button>
						)}
						<Button
							variant={editing ? "default" : "outline"}
							onClick={() => setEditing(!editing)}
						>
							<HugeiconsIcon icon={editing ? Tick02Icon : Edit02Icon} />
							{editing ? "Done" : "Edit"}
						</Button>
						<DropdownMenu>
							<DropdownMenuTrigger
								render={<Button variant="ghost" size="icon" />}
							>
								<HugeiconsIcon icon={MoreHorizontal} />
								<span className="sr-only">More for this dashboard</span>
							</DropdownMenuTrigger>
							<DropdownMenuContent>
								<DropdownMenuItem onSelect={() => setRenaming(true)}>
									<HugeiconsIcon icon={Edit02Icon} /> Rename
								</DropdownMenuItem>
								<DropdownMenuItem onSelect={() => setDeleting(true)}>
									<HugeiconsIcon icon={Delete02Icon} /> Delete
								</DropdownMenuItem>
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
					Shared with the workspace. Each gadget shows what you can read.{" "}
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
								setEditing(true);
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
