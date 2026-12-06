import { UserGroupIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import {
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
} from "#/components/ui/sidebar";
import { dashboardsQueryOptions } from "#/lib/data/dashboard";

/** The dashboards shared with the workspace, for everyone who can read it. */
export function NavDashboards({ workspaceId }: { workspaceId: string }) {
	const { data: dashboards = [] } = useQuery(
		dashboardsQueryOptions({ workspaceId }),
	);
	const { dashboardId: activeId } = useParams({ strict: false });
	const shared = dashboards.filter((dashboard) => dashboard.shared === 1);
	if (shared.length === 0) return null;

	return (
		<SidebarGroup>
			<SidebarGroupLabel>Shared dashboards</SidebarGroupLabel>
			<SidebarGroupContent>
				<SidebarMenu aria-label="Shared dashboards">
					{shared.map((dashboard) => (
						<SidebarMenuItem key={dashboard.id}>
							<SidebarMenuButton
								isActive={dashboard.id === activeId}
								render={
									<Link
										to="/$id/dashboards/$dashboardId"
										params={{ id: workspaceId, dashboardId: dashboard.id }}
									/>
								}
							>
								<HugeiconsIcon icon={UserGroupIcon} />
								<span className="truncate" title={dashboard.name}>
									{dashboard.name}
								</span>
							</SidebarMenuButton>
						</SidebarMenuItem>
					))}
				</SidebarMenu>
			</SidebarGroupContent>
		</SidebarGroup>
	);
}
