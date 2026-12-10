import { Alert02Icon, PackageIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
	formatTargetDate,
	ModuleProgressBar,
} from "#/components/module/module-progress";
import { ArchivedBanner } from "#/components/project/archived-banner";
import {
	type IssueFieldChanges,
	IssueList,
} from "#/components/project/issue-list";
import { ProjectHeader } from "#/components/project/project-header";
import { useMarkReleased } from "#/components/release/mark-released";
import { ReleaseDialog } from "#/components/release/release-dialog";
import { ReleaseNotesDialog } from "#/components/release/release-notes-dialog";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/components/ui/breadcrumb";
import { Button } from "#/components/ui/button";
import { usePrepareMove } from "#/components/workflow/use-prepare-move";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	invalidateItemChange,
	issuesQueryOptions,
	updateIssue,
} from "#/lib/data/issue";
import { labelsQueryOptions } from "#/lib/data/label";
import {
	ensureProjectAccessData,
	useProjectAccess,
} from "#/lib/data/project-members";
import {
	isReleaseOverdue,
	releaseQueryOptions,
	releasesQueryOptions,
} from "#/lib/data/release";
import { statesQueryOptions } from "#/lib/data/state";
import { localDay } from "#/lib/due-date";
import { toastError } from "#/lib/errors";
import { applyPatchTo, type Patch, revertPatchIn } from "#/lib/optimistic";
import { formatPoints } from "#/lib/points";
import { cn } from "#/lib/utils";

export const Route = createFileRoute(
	"/(workspace)/$id/projects/$projectId/releases/$releaseId",
)({
	component: RouteComponent,
	loader: async ({
		context: { queryClient },
		params: { projectId, releaseId },
	}) => {
		const ensureProject = (projectId: string) =>
			Promise.all([
				ensureProjectAccessData(queryClient, projectId),
				queryClient.ensureQueryData(statesQueryOptions({ projectId })),
				queryClient.ensureQueryData(issuesQueryOptions({ projectId })),
				queryClient.ensureQueryData(labelsQueryOptions({ projectId })),
				queryClient.ensureQueryData(releasesQueryOptions({ projectId })),
			]);
		// The page goes by the release's own project, as the module page does.
		const [found] = await Promise.all([
			queryClient.ensureQueryData(releaseQueryOptions({ id: releaseId })),
			ensureProject(projectId),
		]);
		if (found.projectId !== projectId) await ensureProject(found.projectId);
	},
});

const STATUS_LABELS = {
	unreleased: "Unreleased",
	released: "Released",
	archived: "Archived",
} as const;

function RouteComponent() {
	const { id: workspaceId, releaseId } = Route.useParams();
	const queryClient = useQueryClient();
	const { data: found } = useSuspenseQuery(
		releaseQueryOptions({ id: releaseId }),
	);
	const projectId = found.projectId;
	usePageTitle(found.name);

	const { data: states } = useSuspenseQuery(statesQueryOptions({ projectId }));
	const { data: issues } = useSuspenseQuery(issuesQueryOptions({ projectId }));
	const { data: labels } = useSuspenseQuery(labelsQueryOptions({ projectId }));
	const { members, canWrite, canManage, isArchived } =
		useProjectAccess(projectId);
	const editable = canManage && !isArchived;
	const markReleased = useMarkReleased(projectId);

	const groupOf = new Map(states.map((state) => [state.id, state.group]));
	const items = issues.filter((issue) =>
		issue.fixReleaseIds.includes(found.id),
	);
	const open = items.filter((issue) => {
		const group = groupOf.get(issue.state);
		return group !== "completed" && group !== "cancelled";
	});
	const overdue = isReleaseOverdue(found, localDay());

	const { move: prepareMove } = usePrepareMove(projectId);
	const { mutate: changeItem } = useMutation({
		mutationFn: (
			input: {
				id: string;
				state?: string;
				resolutionId?: string;
			} & IssueFieldChanges,
		) => updateIssue(input),
		onMutate: async ({ id, ...changes }) => {
			const { queryKey } = issuesQueryOptions({ projectId });
			await queryClient.cancelQueries({ queryKey });
			let patch: Patch | undefined;
			queryClient.setQueryData(queryKey, (current) => {
				if (!current) return current;
				const patched = applyPatchTo(current, id, changes);
				patch = patched.patch;
				return patched.items;
			});
			return { patch };
		},
		onError: (e, { id }, context) => {
			toastError(e, "Couldn't save the change.");
			const patch = context?.patch;
			if (!patch) return;
			queryClient.setQueryData(
				issuesQueryOptions({ projectId }).queryKey,
				(current) => current && revertPatchIn(current, id, patch),
			);
		},
		onSettled: () =>
			Promise.all([
				invalidateItemChange(queryClient, { projectId }),
				queryClient.invalidateQueries({ queryKey: ["issues", projectId] }),
			]),
	});

	return (
		<div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
			<ProjectHeader
				workspaceId={workspaceId}
				projectId={projectId}
				section="releases"
			/>
			<div className="flex h-10 w-full shrink-0 items-center border-b px-4 sm:px-5">
				<Breadcrumb>
					<BreadcrumbList>
						<BreadcrumbItem>
							<BreadcrumbLink
								render={
									<Link
										to="/$id/projects/$projectId/releases"
										params={{ id: workspaceId, projectId }}
										className="flex items-center gap-1"
									/>
								}
							>
								<HugeiconsIcon icon={PackageIcon} className="size-4" />
								Releases
							</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						<BreadcrumbItem>
							<BreadcrumbPage className="max-w-48 truncate sm:max-w-none">
								{found.name}
							</BreadcrumbPage>
						</BreadcrumbItem>
					</BreadcrumbList>
				</Breadcrumb>
			</div>
			{isArchived && <ArchivedBanner className="mx-4 mt-3 sm:mx-5" />}
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="flex flex-col gap-5 px-4 py-5 sm:px-9">
					<div className="flex flex-wrap items-start justify-between gap-3">
						<h1 className="min-w-0 text-xl font-semibold [overflow-wrap:anywhere]">
							{found.name}
						</h1>
						<div className="flex shrink-0 flex-wrap items-center gap-2">
							<ReleaseNotesDialog
								releaseId={found.id}
								releaseName={found.name}
							/>
							{editable && (
								<>
									<ReleaseDialog
										projectId={projectId}
										existing={found}
										trigger={<Button variant="outline">Edit</Button>}
									/>
									{found.status !== "released" && (
										<Button
											disabled={markReleased.isPending}
											onClick={() => markReleased.start(found)}
										>
											Mark released
										</Button>
									)}
								</>
							)}
						</div>
					</div>
					{found.description && (
						<p className="max-w-prose text-sm/relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
							{found.description}
						</p>
					)}
					<dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
						<div className="flex gap-2">
							<dt className="text-muted-foreground">Status</dt>
							<dd>{STATUS_LABELS[found.status]}</dd>
						</div>
						{found.startDate && (
							<div className="flex gap-2">
								<dt className="text-muted-foreground">Start date</dt>
								<dd>{formatTargetDate(found.startDate)}</dd>
							</div>
						)}
						<div className="flex gap-2">
							<dt className="text-muted-foreground">Release date</dt>
							<dd className={cn(overdue && "font-medium text-destructive")}>
								{found.releaseDate
									? formatTargetDate(found.releaseDate)
									: "No release date"}
								{overdue && " · Overdue"}
							</dd>
						</div>
						<div className="flex gap-2">
							<dt className="text-muted-foreground">Story points</dt>
							<dd>{formatPoints(found.progress.points.total)}</dd>
						</div>
					</dl>
					<ModuleProgressBar
						progress={found.progress}
						label="Release progress"
						className="max-w-xl"
					/>
					{open.length > 0 && (
						<Alert className="max-w-xl" role="status">
							<AlertTitle className="flex items-center gap-1.5">
								<HugeiconsIcon icon={Alert02Icon} className="size-4" />
								{open.length === 1
									? "1 work item isn't completed"
									: `${open.length} work items aren't completed`}
							</AlertTitle>
							<AlertDescription>
								<ul className="flex flex-col gap-0.5">
									{open.map((issue) => (
										<li key={issue.id} className="[overflow-wrap:anywhere]">
											<Link
												to="/$id/browse/$issueId"
												params={{ id: workspaceId, issueId: issue.id }}
												className="font-medium text-foreground hover:underline"
											>
												{issue.id}
											</Link>{" "}
											{issue.title}
										</li>
									))}
								</ul>
							</AlertDescription>
						</Alert>
					)}
				</div>
				<div className="border-t px-4 pt-4 sm:px-9">
					<h2 className="text-sm font-medium">Work items</h2>
				</div>
				{items.length === 0 ? (
					<p className="px-4 py-3 text-sm text-muted-foreground sm:px-9">
						No work items have this fix release yet. Set it in a work item's Fix
						release field.
					</p>
				) : (
					<div className="flex flex-col sm:px-5">
						<IssueList
							issues={items}
							labels={labels}
							states={states}
							members={members}
							workspaceId={workspaceId}
							onStateChange={
								canWrite
									? (id, state) => prepareMove({ id, state }, changeItem)
									: undefined
							}
							onFieldChange={
								canWrite
									? (id, changes) => changeItem({ id, ...changes })
									: undefined
							}
						/>
					</div>
				)}
			</div>
			{markReleased.dialog}
		</div>
	);
}
