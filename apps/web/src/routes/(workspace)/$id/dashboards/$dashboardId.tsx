import { ORPCError } from "@orpc/client";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { DashboardView } from "#/components/dashboard/dashboard-view";
import { dashboardQueryOptions } from "#/lib/data/dashboard";

type DashboardSearch = { edit?: true };

export const Route = createFileRoute(
	"/(workspace)/$id/dashboards/$dashboardId",
)({
	component: RouteComponent,
	validateSearch: (search: Record<string, unknown>): DashboardSearch =>
		search.edit === true || search.edit === "true" ? { edit: true } : {},
	// A shared dashboard of a public workspace opens for anyone. A visitor who
	// can't read this one is asked to sign in, since it may be private.
	loader: ({ context: { queryClient }, params: { dashboardId }, location }) =>
		queryClient
			.ensureQueryData(dashboardQueryOptions({ id: dashboardId }))
			.catch((error) => {
				if (error instanceof ORPCError && error.code === "UNAUTHORIZED") {
					throw redirect({
						to: "/signin",
						search: { redirect: location.href },
					});
				}
				throw error;
			}),
});

function RouteComponent() {
	const { id: workspaceId, dashboardId } = Route.useParams();
	const { edit } = Route.useSearch();
	const navigate = Route.useNavigate();
	return (
		<DashboardView
			workspaceId={workspaceId}
			dashboardId={dashboardId}
			editing={edit === true}
			onEditingChange={(on) =>
				navigate({ search: on ? { edit: true } : {}, replace: true })
			}
		/>
	);
}
