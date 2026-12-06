import {
	Calendar03Icon,
	KanbanIcon,
	LeftToRightListBulletIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useLinkProps } from "@tanstack/react-router";
import { projectQueryOptions } from "#/lib/data/project";
import { DynamicIcon } from "../dynamic-icon";
import { Button } from "../ui/button";

export type ProjectView = "board" | "list" | "calendar";

const VIEWS = [
	{ value: "board", label: "Board", icon: KanbanIcon },
	{ value: "list", label: "List", icon: LeftToRightListBulletIcon },
	{ value: "calendar", label: "Calendar", icon: Calendar03Icon },
] as const;

// Switches the work items page between board, list and calendar, keeping its filters.
function ViewToggle({
	projectId,
	workspaceId,
	view,
}: {
	projectId: string;
	workspaceId: string;
	view: ProjectView;
}) {
	return (
		<div className="ms-auto flex shrink-0 items-center gap-0.5">
			{VIEWS.map((option) => (
				<Button
					key={option.value}
					size="sm"
					variant="ghost"
					className="text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
					aria-current={view === option.value ? "page" : undefined}
					render={
						<Link
							to="/$id/projects/$projectId"
							params={{ id: workspaceId, projectId }}
							search={(previous) => ({
								...previous,
								view: option.value === "board" ? undefined : option.value,
							})}
							activeOptions={{ exact: true }}
							replace
						/>
					}
				>
					<HugeiconsIcon icon={option.icon} />
					{option.label}
				</Button>
			))}
		</div>
	);
}

export function ProjectHeader({
	projectId,
	workspaceId,
	view,
	section = "items",
}: {
	projectId: string;
	workspaceId: string;
	/** Shows the board/list/calendar toggle, on the work items page. */
	view?: ProjectView;
	/** Which tab is open: the work items, the cycles, the modules, the releases, the timeline or the insights. */
	section?:
		| "items"
		| "cycles"
		| "modules"
		| "releases"
		| "timeline"
		| "insights";
}) {
	const { data: project } = useSuspenseQuery(
		projectQueryOptions({ projectId }),
	);

	// The router marks every link to the project root current on all its pages,
	// and the open tab already says which page this is.
	const { "aria-current": _ariaCurrent, ...projectLinkProps } = useLinkProps({
		to: "/$id/projects/$projectId",
		params: { projectId: project.id, id: workspaceId },
	});

	return (
		<div className="flex w-full shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-1.5 sm:h-11 sm:flex-nowrap sm:overflow-x-auto sm:py-0">
			<a
				{...projectLinkProps}
				className="group flex min-w-0 items-center gap-2"
			>
				<div className="flex shrink-0 items-center justify-center rounded-sm bg-secondary p-1.5">
					<DynamicIcon name={project.icon} className="size-4" />
				</div>
				<h3 className="max-w-48 truncate font-medium group-hover:underline sm:max-w-none sm:whitespace-nowrap">
					{project.name}
				</h3>
			</a>
			<div className="order-last -m-1 flex w-[calc(100%+0.5rem)] items-center gap-2 overflow-x-auto p-1 sm:order-none sm:my-0 sm:me-0 sm:p-0 sm:ms-3 sm:w-auto sm:shrink-0 sm:overflow-visible">
				<Button
					render={
						<Link
							to="/$id/projects/$projectId"
							params={{ id: workspaceId, projectId }}
							// The router would mark this link current on every child
							// route, and its aria-current wins over the Button's.
							activeOptions={{ exact: true, includeSearch: false }}
						/>
					}
					size="sm"
					variant="ghost"
					className="text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
					aria-current={section === "items" ? "page" : undefined}
				>
					Work items
				</Button>
				<Button
					render={
						<Link
							to="/$id/projects/$projectId/cycles"
							params={{ id: workspaceId, projectId }}
						/>
					}
					size="sm"
					variant="ghost"
					className="text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
					aria-current={section === "cycles" ? "page" : undefined}
				>
					Cycles
				</Button>
				<Button
					render={
						<Link
							to="/$id/projects/$projectId/modules"
							params={{ id: workspaceId, projectId }}
						/>
					}
					size="sm"
					variant="ghost"
					className="text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
					aria-current={section === "modules" ? "page" : undefined}
				>
					Modules
				</Button>
				<Button
					render={
						<Link
							to="/$id/projects/$projectId/releases"
							params={{ id: workspaceId, projectId }}
						/>
					}
					size="sm"
					variant="ghost"
					className="text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
					aria-current={section === "releases" ? "page" : undefined}
				>
					Releases
				</Button>
				<Button
					render={
						<Link
							to="/$id/projects/$projectId/timeline"
							params={{ id: workspaceId, projectId }}
						/>
					}
					size="sm"
					variant="ghost"
					className="text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
					aria-current={section === "timeline" ? "page" : undefined}
				>
					Timeline
				</Button>
				<Button
					render={
						<Link
							to="/$id/projects/$projectId/insights"
							params={{ id: workspaceId, projectId }}
						/>
					}
					size="sm"
					variant="ghost"
					className="text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
					aria-current={section === "insights" ? "page" : undefined}
				>
					Insights
				</Button>
			</div>
			{view && (
				<ViewToggle
					projectId={projectId}
					workspaceId={workspaceId}
					view={view}
				/>
			)}
		</div>
	);
}
