import {
	DashboardSquare01Icon,
	HomeIcon,
	PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { tables } from "@smelp/db";
import { Link, useMatchRoute, useParams } from "@tanstack/react-router";
import { useShortcut, useShortcutHint } from "@ui-sdk/react/shortcuts";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
} from "#/components/ui/sidebar";
import { useWorkspaceViewer } from "#/lib/workspace-viewer";
import { openCreateIssueDialog } from "../issue/create-issue-dialog-store";
import { Button } from "../ui/button";
import { NavProjects } from "./nav-projects";
import { NavSavedSearches } from "./nav-saved-searches";
import { NavWorkspaces } from "./nav-workspaces";

export function AppSidebar({
	workspace,
	projects,
}: {
	workspace: tables["workspace"];
	projects: (tables["project"] & {
		isMember: boolean;
		isArchived: boolean;
		role: tables["auth_space_member"]["role"] | null;
	})[];
}) {
	const matchRoute = useMatchRoute();
	const params = useParams({ strict: false });
	const viewerMode = useWorkspaceViewer().mode;
	const isPublic = viewerMode === "public";
	const isInstanceAdmin = viewerMode === "instanceAdmin";

	// New work items go into the project on screen. Issue ids are "<projectId>-<n>".
	const currentProjectId =
		params.projectId ?? params.issueId?.replace(/-\d+$/, "");
	// Archived projects are read-only, so they leave the sidebar and can't take new work items.
	// Outside readers and instance admins see every project they're shown, not only ones they joined.
	const myProjects = projects.filter(
		(project) =>
			(isPublic || isInstanceAdmin || project.isMember) && !project.isArchived,
	);
	// Project settings carry a projectId too, but they aren't the project's own screens.
	const activeProjectId =
		params.issueId ||
		matchRoute({ to: "/$id/projects/$projectId", fuzzy: true })
			? currentProjectId
			: undefined;
	// Project guests read and comment but can't add work items.
	const isGuestIn = (project: (typeof projects)[number]) =>
		!isInstanceAdmin && project.role === "guest";
	const creatableProjects = myProjects.filter((project) => !isGuestIn(project));
	const isOnReadOnlyProject = projects.some(
		(project) =>
			project.id === currentProjectId &&
			(project.isArchived || isGuestIn(project)),
	);
	const targetProject = isOnReadOnlyProject
		? undefined
		: (creatableProjects.find((project) => project.id === currentProjectId) ??
			creatableProjects[0]);
	const createWorkItem = () =>
		targetProject &&
		openCreateIssueDialog({
			workspaceId: workspace.id,
			projectId: targetProject.id,
			projectName: targetProject.name,
		});
	// Registered here rather than in the Sidebar's children: on mobile those sit
	// in a Drawer that unmounts them while it's closed.
	const offersCreate = !isPublic && creatableProjects.length > 0;
	useShortcut(offersCreate ? "c" : null, createWorkItem, {
		description: "Create a work item",
		when: () => !!targetProject,
	});
	const createHint = useShortcutHint("c");

	return (
		<Sidebar
			variant={"inset"}
			className="top-[calc(var(--header-height)+env(safe-area-inset-top))] h-[calc(100svh-var(--header-height)-env(safe-area-inset-top))]!"
		>
			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupContent>
						<SidebarMenu>
							{offersCreate && (
								<SidebarMenuItem>
									<Button
										variant="outline"
										size="lg"
										className="mb-2 w-full"
										disabled={!targetProject}
										onClick={createWorkItem}
										aria-keyshortcuts={createHint.ariaKeyshortcuts}
									>
										<HugeiconsIcon icon={PlusSignIcon} />
										New work item
										<kbd aria-hidden className="ms-auto">
											{createHint.text}
										</kbd>
									</Button>
								</SidebarMenuItem>
							)}
							<SidebarMenuItem>
								<SidebarMenuButton
									render={<Link to="/$id" params={{ id: workspace.id }} />}
									isActive={
										!!matchRoute({
											to: "/$id",
											params: { id: workspace.id },
											fuzzy: false,
										})
									}
								>
									<HugeiconsIcon icon={HomeIcon} />
									Home
								</SidebarMenuButton>
							</SidebarMenuItem>
							{/* Gadgets search as a member, so outside readers have none. */}
							{!isPublic && (
								<SidebarMenuItem>
									<SidebarMenuButton
										render={
											<Link
												to="/$id/dashboards"
												params={{ id: workspace.id }}
											/>
										}
										isActive={
											!!matchRoute({
												to: "/$id/dashboards",
												params: { id: workspace.id },
												fuzzy: true,
											})
										}
									>
										<HugeiconsIcon icon={DashboardSquare01Icon} />
										Dashboards
									</SidebarMenuButton>
								</SidebarMenuItem>
							)}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
				<NavWorkspaces workspace={workspace} />
				<NavSavedSearches workspaceId={workspace.id} />
				<NavProjects
					workspace={workspace}
					projects={myProjects}
					activeProjectId={activeProjectId}
				/>
			</SidebarContent>
		</Sidebar>
	);
}
