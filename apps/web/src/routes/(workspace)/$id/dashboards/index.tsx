import {
	DashboardSquare01Icon,
	PlusSignIcon,
	UserGroupIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { DashboardNameDialog } from "#/components/dashboard/dashboard-name-dialog";
import { Button } from "#/components/ui/button";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	dashboardsQueryOptions,
	useDashboardMutations,
} from "#/lib/data/dashboard";
import { formatRelativeTime } from "#/lib/utils";
import { requireMemberViewer } from "#/lib/workspace-viewer";

export const Route = createFileRoute("/(workspace)/$id/dashboards/")({
	component: RouteComponent,
	// Gadgets run as a member: what someone reads from outside isn't searchable.
	beforeLoad: ({ context: { viewer }, params: { id }, location }) =>
		requireMemberViewer(viewer, id, location.href),
	loader: ({ context: { queryClient }, params: { id } }) =>
		queryClient.ensureQueryData(dashboardsQueryOptions({ workspaceId: id })),
});

function RouteComponent() {
	const { id: workspaceId } = Route.useParams();
	usePageTitle("Dashboards");
	const navigate = useNavigate();
	const { data: dashboards } = useSuspenseQuery(
		dashboardsQueryOptions({ workspaceId }),
	);
	const { create } = useDashboardMutations(workspaceId);
	const [creating, setCreating] = useState(false);

	return (
		<div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-8">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h1 className="text-xl font-medium">Dashboards</h1>
				<Button onClick={() => setCreating(true)}>
					<HugeiconsIcon icon={PlusSignIcon} />
					New dashboard
				</Button>
			</div>
			{dashboards.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					A dashboard is a page of gadgets you arrange yourself, like lists of
					the work items a search finds, across every project you're in.
				</p>
			) : (
				<ul className="divide-y rounded-md border">
					{dashboards.map((dashboard) => (
						<li key={dashboard.id}>
							<Link
								to="/$id/dashboards/$dashboardId"
								params={{ id: workspaceId, dashboardId: dashboard.id }}
								className="flex min-w-0 items-center gap-3 px-3 py-2.5 hover:bg-muted"
							>
								<HugeiconsIcon
									icon={
										dashboard.shared === 1
											? UserGroupIcon
											: DashboardSquare01Icon
									}
									aria-hidden
									className="size-4 shrink-0 text-muted-foreground"
								/>
								<span className="min-w-0 flex-1 truncate font-medium">
									{dashboard.name}
								</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{dashboard.shared === 1 && !dashboard.canEdit
										? "Shared · "
										: ""}
									{formatRelativeTime(dashboard.updatedAt)}
								</span>
							</Link>
						</li>
					))}
				</ul>
			)}
			<DashboardNameDialog
				open={creating}
				onOpenChange={setCreating}
				title="New dashboard"
				initialName=""
				submitLabel="Create dashboard"
				isPending={create.isPending}
				onSubmit={(name) =>
					create.mutate(
						{ name },
						{
							onSuccess: (dashboard) => {
								setCreating(false);
								navigate({
									to: "/$id/dashboards/$dashboardId",
									params: { id: workspaceId, dashboardId: dashboard.id },
									search: { edit: true },
								});
							},
						},
					)
				}
			/>
		</div>
	);
}
