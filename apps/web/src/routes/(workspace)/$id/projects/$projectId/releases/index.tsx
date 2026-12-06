import {
	Archive02Icon,
	ArchiveRestoreIcon,
	ArrowDown01Icon,
	ArrowUp01Icon,
	CheckmarkCircle02Icon,
	Delete02Icon,
	Edit02Icon,
	MoreHorizontal,
	PlusSignIcon,
	Undo02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReleaseStatus } from "@smelp/db";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { formatTargetDate } from "#/components/module/module-progress";
import { ArchivedBanner } from "#/components/project/archived-banner";
import { ProjectHeader } from "#/components/project/project-header";
import { useMarkReleased } from "#/components/release/mark-released";
import { ReleaseDialog } from "#/components/release/release-dialog";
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
import { usePageTitle } from "#/hooks/use-page-title";
import { invalidateItemPages } from "#/lib/data/issue";
import { projectQueryOptions } from "#/lib/data/project";
import { useProjectAccess } from "#/lib/data/project-members";
import {
	deleteRelease,
	invalidateReleases,
	isReleaseOverdue,
	type Release,
	releasesQueryOptions,
	reorderReleases,
	updateRelease,
} from "#/lib/data/release";
import { localDay } from "#/lib/due-date";
import { toastError } from "#/lib/errors";
import { cn } from "#/lib/utils";

export const Route = createFileRoute(
	"/(workspace)/$id/projects/$projectId/releases/",
)({
	component: RouteComponent,
	loader: async ({ context: { queryClient }, params: { projectId } }) => {
		await Promise.all([
			queryClient.ensureQueryData(projectQueryOptions({ projectId })),
			queryClient.ensureQueryData(releasesQueryOptions({ projectId })),
		]);
	},
});

const GROUPS: { status: ReleaseStatus; label: string; empty: string }[] = [
	{ status: "unreleased", label: "Unreleased", empty: "Nothing planned." },
	{ status: "released", label: "Released", empty: "Nothing released yet." },
	{ status: "archived", label: "Archived", empty: "" },
];

function RouteComponent() {
	const { id: workspaceId, projectId } = Route.useParams();
	const { data: project } = useSuspenseQuery(
		projectQueryOptions({ projectId }),
	);
	usePageTitle(`Releases · ${project.name}`);
	const { data: releases } = useSuspenseQuery(
		releasesQueryOptions({ projectId }),
	);
	const { isArchived, canManage } = useProjectAccess(projectId);
	const editable = canManage && !isArchived;
	const today = localDay();

	const queryClient = useQueryClient();
	const markReleased = useMarkReleased(projectId);
	const reorder = useMutation({
		mutationFn: reorderReleases,
		onError: (e) => toastError(e, "Couldn't move the release."),
		onSettled: () => invalidateReleases(queryClient, projectId),
	});

	// Moves a release past its neighbour in the same group, keeping every other
	// release where it is in the project's order.
	const move = (release: Release, offset: -1 | 1) => {
		const ids = releases.map((r) => r.id);
		const sameGroup = releases.filter((r) => r.status === release.status);
		const neighbour = sameGroup[sameGroup.indexOf(release) + offset];
		if (!neighbour) return;
		const from = ids.indexOf(release.id);
		const to = ids.indexOf(neighbour.id);
		ids[from] = neighbour.id;
		ids[to] = release.id;
		reorder.mutate({ projectId, releaseIds: ids });
	};

	return (
		<div className="flex h-full w-full min-h-0 flex-col overflow-hidden">
			<ProjectHeader
				workspaceId={workspaceId}
				projectId={projectId}
				section="releases"
			/>
			{isArchived && <ArchivedBanner className="mx-4 mt-3" />}
			<div className="min-h-0 flex-1 overflow-y-auto p-4">
				<div className="mx-auto flex max-w-3xl flex-col gap-6">
					<div className="flex items-center justify-between gap-2">
						<h1 className="text-lg font-medium">Releases</h1>
						{editable && (
							<ReleaseDialog
								projectId={projectId}
								trigger={
									<Button>
										<HugeiconsIcon icon={PlusSignIcon} />
										New release
									</Button>
								}
							/>
						)}
					</div>
					{releases.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							No releases yet.{" "}
							{editable
								? "Create one for each version you plan to ship."
								: "A project admin can create one for each version the project ships."}
						</p>
					) : (
						GROUPS.map((group) => {
							const inGroup = releases.filter(
								(release) => release.status === group.status,
							);
							// Archived releases only take space once there are some.
							if (inGroup.length === 0 && !group.empty) return null;
							const headingId = `releases-${group.status}`;
							return (
								<section
									key={group.status}
									aria-labelledby={headingId}
									className="flex flex-col gap-2"
								>
									<h2
										id={headingId}
										className="flex items-baseline gap-2 text-sm font-medium"
									>
										{group.label}
										<span className="text-xs font-normal text-muted-foreground tabular-nums">
											{inGroup.length}
										</span>
									</h2>
									{inGroup.length === 0 ? (
										<p className="text-sm text-muted-foreground">
											{group.empty}
										</p>
									) : (
										<ul className="flex flex-col divide-y rounded-lg border">
											{inGroup.map((release, index) => (
												<ReleaseRow
													key={release.id}
													workspaceId={workspaceId}
													projectId={projectId}
													release={release}
													overdue={isReleaseOverdue(release, today)}
													editable={editable}
													canMoveUp={index > 0 && !reorder.isPending}
													canMoveDown={
														index < inGroup.length - 1 && !reorder.isPending
													}
													onMove={(offset) => move(release, offset)}
													onMarkReleased={() => markReleased.start(release)}
												/>
											))}
										</ul>
									)}
								</section>
							);
						})
					)}
				</div>
			</div>
			{markReleased.dialog}
		</div>
	);
}

function ReleaseRow({
	workspaceId,
	projectId,
	release,
	overdue,
	editable,
	canMoveUp,
	canMoveDown,
	onMove,
	onMarkReleased,
}: {
	workspaceId: string;
	projectId: string;
	release: Release;
	overdue: boolean;
	editable: boolean;
	canMoveUp: boolean;
	canMoveDown: boolean;
	onMove: (offset: -1 | 1) => void;
	onMarkReleased: () => void;
}) {
	const queryClient = useQueryClient();
	const [editing, setEditing] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const options = {
		onError: (e: Error) => toastError(e, "Couldn't change the release."),
		onSettled: () => invalidateReleases(queryClient, projectId),
	};
	const setStatus = useMutation({
		mutationFn: (status: ReleaseStatus) =>
			updateRelease({ id: release.id, status }),
		...options,
	});
	// Deleting a release takes it off its work items, so their pages and the
	// board show them without it.
	const remove = useMutation({
		mutationFn: deleteRelease,
		onError: options.onError,
		onSettled: () =>
			Promise.all([
				invalidateReleases(queryClient, projectId),
				queryClient.invalidateQueries({ queryKey: ["issues", projectId] }),
				invalidateItemPages(queryClient),
			]),
	});

	return (
		<li className="flex items-start gap-3 p-3">
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
					<Link
						to="/$id/projects/$projectId/releases/$releaseId"
						params={{ id: workspaceId, projectId, releaseId: release.id }}
						className="min-w-0 font-medium [overflow-wrap:anywhere] hover:underline"
					>
						{release.name}
					</Link>
					<span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
						{release.startDate && (
							<span>Start: {formatTargetDate(release.startDate)}</span>
						)}
						{release.releaseDate ? (
							<span className={cn(overdue && "font-medium text-destructive")}>
								{release.status === "unreleased" ? "Due" : "Released"}:{" "}
								{formatTargetDate(release.releaseDate)}
								{overdue && " · Overdue"}
							</span>
						) : (
							<span>No release date</span>
						)}
					</span>
				</div>
				{release.description && (
					<p className="line-clamp-2 text-sm text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">
						{release.description}
					</p>
				)}
			</div>
			{editable && (
				<>
					<DropdownMenu>
						<DropdownMenuTrigger
							render={<Button variant="ghost" size="icon" className="-my-1" />}
						>
							<HugeiconsIcon icon={MoreHorizontal} />
							<span className="sr-only">{`More for ${release.name}`}</span>
						</DropdownMenuTrigger>
						<DropdownMenuContent>
							<DropdownMenuItem onSelect={() => setEditing(true)}>
								<HugeiconsIcon icon={Edit02Icon} /> Edit
							</DropdownMenuItem>
							{release.status !== "released" && (
								<DropdownMenuItem onSelect={onMarkReleased}>
									<HugeiconsIcon icon={CheckmarkCircle02Icon} /> Mark released
								</DropdownMenuItem>
							)}
							{release.status !== "unreleased" && (
								<DropdownMenuItem
									onSelect={() => setStatus.mutate("unreleased")}
								>
									<HugeiconsIcon
										icon={
											release.status === "archived"
												? ArchiveRestoreIcon
												: Undo02Icon
										}
									/>{" "}
									Mark unreleased
								</DropdownMenuItem>
							)}
							{release.status !== "archived" && (
								<DropdownMenuItem onSelect={() => setStatus.mutate("archived")}>
									<HugeiconsIcon icon={Archive02Icon} /> Archive
								</DropdownMenuItem>
							)}
							<DropdownMenuSeparator />
							<DropdownMenuItem
								disabled={!canMoveUp}
								onSelect={() => onMove(-1)}
							>
								<HugeiconsIcon icon={ArrowUp01Icon} /> Move up
							</DropdownMenuItem>
							<DropdownMenuItem
								disabled={!canMoveDown}
								onSelect={() => onMove(1)}
							>
								<HugeiconsIcon icon={ArrowDown01Icon} /> Move down
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem onSelect={() => setDeleting(true)}>
								<HugeiconsIcon icon={Delete02Icon} /> Delete
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
					<ReleaseDialog
						projectId={projectId}
						existing={release}
						open={editing}
						onOpenChange={setEditing}
					/>
					<AlertDialog
						open={deleting}
						onOpenChange={setDeleting}
						pendingAnnouncement="Deleting release"
					>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Delete {release.name}?</AlertDialogTitle>
								<AlertDialogDescription>
									The release is deleted. To keep it out of the way but on
									record, archive it instead. This action cannot be undone.
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel>Cancel</AlertDialogCancel>
								<AlertDialogAction
									variant="destructive"
									// onError already reports the failure.
									action={() =>
										remove.mutateAsync({ id: release.id }).catch(() => {})
									}
								>
									Delete release
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				</>
			)}
		</li>
	);
}
