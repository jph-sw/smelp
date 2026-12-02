import {
	ChevronUpIcon,
	MoreHorizontal,
	Setting07Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { tables } from "@smelp/db";
import { Link } from "@tanstack/react-router";
import {
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuButton,
	SidebarMenuItem,
} from "#/components/ui/sidebar";
import { useWorkspaceAccess } from "#/lib/workspace-viewer";
import { DynamicIcon } from "../dynamic-icon";
import { CreateProjectDialog } from "../project/create-project-dialog";
import { Button } from "../ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../ui/collapsible";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";

export function NavProjects({
	workspace,
	projects,
	activeProjectId,
}: {
	workspace: tables["workspace"];
	projects: tables["project"][];
	activeProjectId: string | undefined;
}) {
	const { viewer, canWrite } = useWorkspaceAccess();

	return (
		<Collapsible defaultOpen className="group/collapsible">
			<SidebarGroup>
				<SidebarGroupLabel>
					Projects
					<div className="flex items-center ml-auto">
						{canWrite && <CreateProjectDialog workspace={workspace} />}
						<CollapsibleTrigger
							render={
								<Button
									variant="ghost"
									size="icon-sm"
									className="aria-expanded:bg-transparent"
								/>
							}
							aria-label="Show projects"
						>
							<HugeiconsIcon
								icon={ChevronUpIcon}
								className="transition-transform duration-200 ease-out motion-reduce:transition-none group-data-open/collapsible:rotate-180"
							/>
						</CollapsibleTrigger>
					</div>
				</SidebarGroupLabel>
				<CollapsibleContent>
					<SidebarGroupContent>
						<SidebarMenu>
							{projects.map((project) => (
								<SidebarMenuItem key={project.id}>
									<SidebarMenuButton
										isActive={project.id === activeProjectId}
										render={
											<Link
												to="/$id/projects/$projectId"
												params={{ id: workspace.id, projectId: project.id }}
											/>
										}
									>
										<DynamicIcon name={project.icon} />
										<span className="truncate" title={project.name}>
											{project.name}
										</span>
									</SidebarMenuButton>
									{viewer.mode !== "public" && (
										<DropdownMenu>
											<DropdownMenuTrigger
												render={<SidebarMenuAction showOnHover />}
											>
												<HugeiconsIcon icon={MoreHorizontal} />
												<span className="sr-only">More</span>
											</DropdownMenuTrigger>
											<DropdownMenuContent>
												<DropdownMenuItem
													render={
														<Link
															to="/$id/settings/projects/$projectId"
															params={{
																id: workspace.id,
																projectId: project.id,
															}}
														/>
													}
												>
													<HugeiconsIcon icon={Setting07Icon} /> Settings
												</DropdownMenuItem>
											</DropdownMenuContent>
										</DropdownMenu>
									)}
								</SidebarMenuItem>
							))}
						</SidebarMenu>
					</SidebarGroupContent>
				</CollapsibleContent>
			</SidebarGroup>
		</Collapsible>
	);
}
