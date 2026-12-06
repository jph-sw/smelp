import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { DashboardView } from "#/components/dashboard/dashboard-view";
import { DynamicIcon } from "#/components/dynamic-icon";
import { MyWork, prefetchMyWork } from "#/components/my-work";
import { Button } from "#/components/ui/button";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	type DashboardHome,
	dashboardHomeQueryOptions,
	dashboardQueryOptions,
	useDashboardMutations,
} from "#/lib/data/dashboard";
import { projectsQueryOptions } from "#/lib/data/project";
import { workspaceQueryOptions } from "#/lib/data/workspace";
import { useWorkspaceViewer } from "#/lib/workspace-viewer";

// `overview` shows the regular workspace page even when home opens a
// dashboard, so there's always a way back to it.
type HomeSearch = { overview?: true; edit?: true };

const flag = (value: unknown) => value === true || value === "true";

export const Route = createFileRoute("/(workspace)/$id/")({
	component: RouteComponent,
	validateSearch: (search: Record<string, unknown>): HomeSearch => ({
		...(flag(search.overview) && { overview: true as const }),
		...(flag(search.edit) && { edit: true as const }),
	}),
	loader: async ({ context: { queryClient, viewer }, params: { id } }) => {
		if (viewer.mode === "public") return;
		await Promise.all([
			prefetchMyWork(queryClient, id),
			// A home that can't be read, for whatever reason, leaves the regular page.
			queryClient
				.ensureQueryData(dashboardHomeQueryOptions({ workspaceId: id }))
				.then(
					(home) =>
						home.dashboard &&
						queryClient.ensureQueryData(
							dashboardQueryOptions({ id: home.dashboard.id }),
						),
				)
				.catch(() => null),
		]);
	},
});

function RouteComponent() {
	const { id: workspaceId } = Route.useParams();
	const { overview, edit } = Route.useSearch();
	const navigate = Route.useNavigate();
	const isPublic = useWorkspaceViewer().mode === "public";
	const { data: home } = useQuery({
		...dashboardHomeQueryOptions({ workspaceId }),
		enabled: !isPublic,
	});
	const homeId = home?.dashboard?.id;
	const dashboard = useQuery({
		...dashboardQueryOptions({ id: homeId ?? "" }),
		enabled: homeId !== undefined && !overview,
	});

	if (homeId && !overview) {
		if (dashboard.isPending) return null;
		if (dashboard.isSuccess) {
			return (
				<DashboardView
					workspaceId={workspaceId}
					dashboardId={homeId}
					editing={edit === true}
					onEditingChange={(on) =>
						navigate({ search: on ? { edit: true } : {}, replace: true })
					}
					aside={
						<p className="text-xs text-muted-foreground">
							Your workspace home.{" "}
							<Link
								to="/$id"
								params={{ id: workspaceId }}
								search={{ overview: true }}
								className="underline underline-offset-3"
							>
								Go to the workspace overview
							</Link>
						</p>
					}
				/>
			);
		}
	}
	return <WorkspaceOverview workspaceId={workspaceId} home={home} />;
}

function WorkspaceOverview({
	workspaceId,
	home,
}: {
	workspaceId: string;
	home: DashboardHome | undefined;
}) {
	const { data: workspace } = useSuspenseQuery(
		workspaceQueryOptions({ workspaceId }),
	);
	usePageTitle(workspace.name);
	const { data: projects } = useSuspenseQuery(
		projectsQueryOptions({ workspaceId }),
	);
	const viewerMode = useWorkspaceViewer().mode;
	const isPublic = viewerMode === "public";
	const isInstanceAdmin = viewerMode === "instanceAdmin";
	const shownProjects = projects.filter(
		(project) =>
			(isPublic || isInstanceAdmin || project.isMember) && !project.isArchived,
	);

	return (
		<div className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-8">
			<h1 className="text-xl font-medium [overflow-wrap:anywhere]">
				{workspace.name}
			</h1>
			{home && <HomeChoice workspaceId={workspaceId} home={home} />}
			{!isPublic && <MyWork workspaceId={workspaceId} />}
			{shownProjects.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					{isPublic ? (
						"Nothing here is public yet."
					) : (
						<>
							You aren't in any projects yet. Create one from the sidebar, or{" "}
							<Link
								to="/$id/projects"
								params={{ id: workspaceId }}
								className="underline underline-offset-3"
							>
								browse this workspace's projects
							</Link>
							.
						</>
					)}
				</p>
			) : (
				<div className="space-y-1">
					<h2 className="text-xs font-medium text-muted-foreground">
						{isPublic || isInstanceAdmin ? "Projects" : "Your projects"}
					</h2>
					{shownProjects.map((project) => (
						<Link
							key={project.id}
							to="/$id/projects/$projectId"
							params={{ id: workspaceId, projectId: project.id }}
							className="flex items-center gap-3 rounded-md p-2 transition-colors duration-150 hover:bg-muted"
						>
							<span className="flex shrink-0 rounded-sm bg-secondary p-1.5">
								<DynamicIcon name={project.icon} className="size-4" />
							</span>
							<span className="min-w-0">
								<span className="block truncate text-sm font-medium">
									{project.name}
								</span>
								{project.description && (
									<span className="block truncate text-xs text-muted-foreground">
										{project.description}
									</span>
								)}
							</span>
						</Link>
					))}
				</div>
			)}
		</div>
	);
}

// Shown on the regular page to someone whose home could open a dashboard, so
// they can make this page their home instead, or go back to the dashboard.
function HomeChoice({
	workspaceId,
	home,
}: {
	workspaceId: string;
	home: DashboardHome;
}) {
	const { setHome } = useDashboardMutations(workspaceId);
	const target =
		home.dashboard ?? (home.overview ? home.workspaceDefault : null);
	if (!target) return null;
	return (
		<div
			role="note"
			className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-2 text-sm"
		>
			<p className="min-w-0">
				{home.dashboard ? (
					<>
						Home opens{" "}
						<Link
							to="/$id"
							params={{ id: workspaceId }}
							className="font-medium underline underline-offset-3"
						>
							{target.name}
						</Link>
						.
					</>
				) : (
					<>
						The workspace's home is{" "}
						<Link
							to="/$id/dashboards/$dashboardId"
							params={{ id: workspaceId, dashboardId: target.id }}
							className="font-medium underline underline-offset-3"
						>
							{target.name}
						</Link>
						, but you open this page.
					</>
				)}
			</p>
			<Button
				variant="outline"
				size="sm"
				disabled={setHome.isPending}
				onClick={() => setHome.mutate(home.dashboard ? "overview" : "default")}
			>
				{home.dashboard ? "Make this page my home" : "Use the workspace's home"}
			</Button>
		</div>
	);
}
