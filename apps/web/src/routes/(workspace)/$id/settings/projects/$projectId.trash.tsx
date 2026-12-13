import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { IssueTypeIcon } from "#/components/issue/issue-type-icon";
import { ArchivedBanner } from "#/components/project/archived-banner";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import { toast } from "#/components/ui/toast";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	invalidateRestored,
	purgeIssue,
	restoreIssue,
	type TrashedIssue,
	trashQueryOptions,
} from "#/lib/data/issue";
import {
	ensureProjectAccessData,
	useProjectAccess,
} from "#/lib/data/project-members";
import { toastError } from "#/lib/errors";
import { formatDate, formatRelativeTime } from "#/lib/utils";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/projects/$projectId/trash",
)({
	component: RouteComponent,
	loader: ({ context: { queryClient }, params: { projectId } }) =>
		ensureProjectAccessData(queryClient, projectId),
});

function TrashRow({
	item,
	workspaceId,
	projectId,
	canManage,
}: {
	item: TrashedIssue;
	workspaceId: string;
	projectId: string;
	canManage: boolean;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const restore = useMutation({
		mutationFn: restoreIssue,
		onSuccess: async () => {
			await invalidateRestored(queryClient, {
				projectId,
				issueIds: [item.id],
			});
			toast({
				type: "success",
				description: `Restored ${item.id}.`,
				action: {
					label: "Open",
					onAction: () =>
						navigate({
							to: "/$id/browse/$issueId",
							params: { id: workspaceId, issueId: item.id },
						}),
				},
			});
		},
		onError: (error) =>
			toastError(error, `Couldn't restore ${item.id}. Please try again.`),
	});
	const { mutateAsync: purge, isPending: purging } = useMutation({
		mutationFn: purgeIssue,
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: ["trash", projectId] });
			toast({ type: "success", description: `Deleted ${item.id} for good.` });
		},
		onError: (error) =>
			toastError(error, `Couldn't delete ${item.id}. Please try again.`),
	});
	const busy = restore.isPending || purging;
	const deletedBy = item.deletedByName ?? "Someone";

	return (
		<li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 last:border-b-0">
			<IssueTypeIcon type={item.type} projectId={projectId} />
			<div className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-sm">
					<span className="font-mono text-muted-foreground">{item.id}</span>{" "}
					{item.title}
				</span>
				<span className="text-xs text-muted-foreground">
					{deletedBy} deleted it {formatRelativeTime(item.deletedAt)}. Deleted
					for good on {formatDate(item.purgeAt)}.
				</span>
			</div>
			<Button
				variant="outline"
				size="xs"
				disabled={busy}
				onClick={() => restore.mutate({ id: item.id })}
			>
				Restore<span className="sr-only"> {item.id}</span>
			</Button>
			{canManage && (
				<AlertDialog pendingAnnouncement={`Deleting ${item.id}`}>
					<AlertDialogTrigger
						disabled={busy}
						render={
							<Button
								variant="ghost"
								size="xs"
								className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
							/>
						}
					>
						Delete for good<span className="sr-only"> {item.id}</span>
					</AlertDialogTrigger>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>Delete {item.id} for good?</AlertDialogTitle>
							<AlertDialogDescription>
								It's removed right away with its comments, links and files, and
								can't be restored.
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Cancel</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								// onError already reports the failure.
								action={() => purge({ id: item.id }).catch(() => {})}
							>
								Delete for good
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}
		</li>
	);
}

function RouteComponent() {
	usePageTitle("Trash");
	const { id: workspaceId, projectId } = Route.useParams();
	const { canWrite, canManage, isArchived } = useProjectAccess(projectId);
	const trash = useQuery({
		...trashQueryOptions({ projectId }),
		enabled: canWrite,
	});

	const heading = (
		<div className="space-y-1">
			<h1 className="text-lg font-medium">Trash</h1>
			<p className="text-sm text-muted-foreground">
				Deleted work items stay here with their comments, links and files for 30
				days, then they're deleted for good. Restore one to put it back where it
				was. Project admins can also delete one for good right away.
			</p>
		</div>
	);

	if (isArchived) {
		return (
			<div className="flex flex-col gap-6">
				{heading}
				<ArchivedBanner />
			</div>
		);
	}
	if (!canWrite) {
		return (
			<p className="text-sm text-muted-foreground">
				Only project members who can edit work items can see the trash.
			</p>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			{heading}
			{trash.isPending ? (
				<p className="text-sm text-muted-foreground">Loading…</p>
			) : trash.isError ? (
				<p className="text-sm text-destructive">
					Couldn't load the trash.{" "}
					<button
						type="button"
						className="underline underline-offset-3"
						onClick={() => trash.refetch()}
					>
						Try again
					</button>
				</p>
			) : trash.data.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					The trash is empty. Deleted work items show up here.
				</p>
			) : (
				<ul className="flex flex-col">
					{trash.data.map((item) => (
						<TrashRow
							key={item.id}
							item={item}
							workspaceId={workspaceId}
							projectId={projectId}
							canManage={canManage}
						/>
					))}
				</ul>
			)}
		</div>
	);
}
