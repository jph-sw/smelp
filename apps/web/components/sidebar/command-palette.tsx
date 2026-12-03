import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { tables } from "@smelp/db";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { fuzzyScore } from "@ui-sdk/core/text-match";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandGroupLabel,
	CommandInput,
	CommandItem,
	CommandList,
	CommandStatus,
} from "@ui-sdk/react/command";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "#/components/ui/dialog";
import { useSidebar } from "#/components/ui/sidebar";
import { useDebounce } from "#/hooks/use-debounce";
import { cyclesQueryOptions, formatRange } from "#/lib/data/cycle";
import { searchIssuesQueryOptions } from "#/lib/data/issue";
import { modulesQueryOptions } from "#/lib/data/module";
import { THEME_PREFERENCES, useThemePreference } from "#/lib/theme";
import { useWorkspaceAccess } from "#/lib/workspace-viewer";
import { openCreateIssueDialog } from "../issue/create-issue-dialog-store";
import { StateDot } from "../issue/state-dot";

type PaletteProject = tables["project"] & {
	isMember: boolean;
	isArchived: boolean;
	role: tables["auth_space_member"]["role"] | null;
};

type Entry = {
	value: string;
	label: string;
	detail?: string;
	keywords?: string[];
	run: () => void;
};

const ISSUE_PREFIX = "issue:";

// Work items come already matched by the server. A token score keeps them in
// the list while a local match, like a cycle's name, still wins the highlight.
function paletteFilter(
	item: { value: string; label: string; keywords?: string[] },
	query: string,
) {
	if (item.value.startsWith(ISSUE_PREFIX)) return 0.001;
	return Math.max(
		fuzzyScore(item.label, query),
		...(item.keywords ?? []).map((word) => fuzzyScore(word, query) * 0.9),
	);
}

export function CommandPalette({
	workspace,
	projects,
}: {
	workspace: tables["workspace"];
	projects: PaletteProject[];
}) {
	const [open, setOpen] = useState(false);
	useShortcut("mod+k", () => setOpen(true), {
		description: "Open the command palette",
	});

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogContent
				instant
				showCloseButton={false}
				className="mt-[12dvh] mb-auto gap-0 p-0 sm:max-w-xl"
			>
				<DialogTitle className="sr-only">Command palette</DialogTitle>
				{open && (
					<Palette
						workspace={workspace}
						projects={projects}
						close={() => setOpen(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function Palette({
	workspace,
	projects,
	close,
}: {
	workspace: tables["workspace"];
	projects: PaletteProject[];
	close: () => void;
}) {
	const navigate = useNavigate();
	const params = useParams({ strict: false });
	const { viewer, canWrite, canManage } = useWorkspaceAccess();
	const { toggleSidebar } = useSidebar();
	const [theme, setTheme] = useThemePreference();
	const [text, setText] = useState("");
	const isPublic = viewer.mode === "public";
	const isInstanceAdmin = viewer.mode === "instanceAdmin";
	const workspaceId = workspace.id;

	const shown = projects.filter(
		(project) =>
			(isPublic || isInstanceAdmin || project.isMember) && !project.isArchived,
	);
	const cycles = useQueries({
		queries: shown.map((project) =>
			cyclesQueryOptions({ projectId: project.id }),
		),
	});
	const modules = useQueries({
		queries: shown.map((project) =>
			modulesQueryOptions({ projectId: project.id }),
		),
	});

	const query = useDebounce(text, 250).trim();
	const searching = !isPublic && query.length >= 2 && text.trim().length >= 2;
	const issues = useQuery({
		...searchIssuesQueryOptions({ workspaceId, query }),
		enabled: searching,
		placeholderData: keepPreviousData,
	});
	const issueResults = searching ? (issues.data ?? []) : [];
	const issueSearchFailed = searching && issues.isError;

	const go =
		(to: string, routeParams: Record<string, string> = {}) =>
		() =>
			navigate({ to, params: { id: workspaceId, ...routeParams } });

	const projectEntries: Entry[] = shown.map((project) => ({
		value: `project:${project.id}`,
		label: project.name,
		detail: project.id,
		keywords: [project.id],
		run: go("/$id/projects/$projectId", { projectId: project.id }),
	}));

	const cycleEntries: Entry[] = shown.flatMap((project, index) =>
		(cycles[index]?.data ?? []).map((cycle) => ({
			value: `cycle:${cycle.id}`,
			label: cycle.name,
			detail: `${project.name} · ${formatRange(cycle)}`,
			keywords: [project.name],
			run: go("/$id/projects/$projectId/cycles/$cycleId", {
				projectId: project.id,
				cycleId: cycle.id,
			}),
		})),
	);

	const moduleEntries: Entry[] = shown.flatMap((project, index) =>
		(modules[index]?.data ?? []).map((module) => ({
			value: `module:${module.id}`,
			label: module.name,
			detail: project.name,
			keywords: [project.name],
			run: go("/$id/projects/$projectId/modules/$moduleId", {
				projectId: project.id,
				moduleId: module.id,
			}),
		})),
	);

	const pageEntries: Entry[] = [
		{ value: "page:home", label: "Home", run: go("/$id") },
		{ value: "page:projects", label: "All projects", run: go("/$id/projects") },
		...(viewer.user
			? [
					{
						value: "page:account",
						label: "Account settings",
						keywords: ["profile", "tokens"],
						run: () => navigate({ to: "/account" }),
					},
				]
			: []),
		...(isPublic
			? []
			: [
					{
						value: "settings:workspace",
						label: "Workspace settings",
						run: go("/$id/settings/workspace"),
					},
					{
						value: "settings:members",
						label: "Workspace members",
						keywords: ["invite", "settings"],
						run: go("/$id/settings/workspace/members"),
					},
					...(canWrite
						? [
								{
									value: "settings:activity",
									label: "Workspace activity",
									keywords: ["settings"],
									run: go("/$id/settings/workspace/activity"),
								},
							]
						: []),
					...(canManage
						? [
								{
									value: "settings:import",
									label: "Import from Jira, GitHub, GitLab or Linear",
									keywords: ["settings"],
									run: go("/$id/settings/workspace/import"),
								},
							]
						: []),
					...shown.map((project) => ({
						value: `settings:project:${project.id}`,
						label: `${project.name} settings`,
						keywords: ["states", "labels", "members"],
						run: go("/$id/settings/projects/$projectId", {
							projectId: project.id,
						}),
					})),
				]),
	];

	// Same rule as the sidebar: guests read and comment but can't add work items.
	const creatable = isPublic
		? []
		: shown.filter((project) => isInstanceAdmin || project.role !== "guest");
	const currentProjectId =
		params.projectId ?? params.issueId?.replace(/-\d+$/, "");
	creatable.sort(
		(a, b) =>
			Number(b.id === currentProjectId) - Number(a.id === currentProjectId),
	);
	const actionEntries: Entry[] = [
		...creatable.map((project) => ({
			value: `create:${project.id}`,
			label: `Create a work item in ${project.name}`,
			keywords: ["new", "add"],
			run: () =>
				openCreateIssueDialog({
					workspaceId,
					projectId: project.id,
					projectName: project.name,
				}),
		})),
		{
			value: "action:sidebar",
			label: "Toggle the sidebar",
			run: toggleSidebar,
		},
		...Object.entries(THEME_PREFERENCES)
			.filter(([value]) => value !== theme)
			.map(([value, label]) => ({
				value: `theme:${value}`,
				label: `Switch to ${label.toLowerCase()} theme`,
				keywords: ["theme", "appearance", "dark mode"],
				run: () => setTheme(value as keyof typeof THEME_PREFERENCES),
			})),
	];

	const groups: [string, Entry[]][] = [
		["Actions", actionEntries],
		["Projects", projectEntries],
		["Cycles", cycleEntries],
		["Modules", moduleEntries],
		["Pages", pageEntries],
	];
	const runners = new Map(
		groups.flatMap(([, entries]) =>
			entries.map((entry) => [entry.value, entry.run] as const),
		),
	);

	return (
		<Command
			className="w-full border-0"
			query={text}
			onQueryChange={setText}
			filter={paletteFilter}
			status={issueSearchFailed ? "error" : "idle"}
			onAction={(value) => {
				close();
				if (value.startsWith(ISSUE_PREFIX)) {
					navigate({
						to: "/$id/browse/$issueId",
						params: {
							id: workspaceId,
							issueId: value.slice(ISSUE_PREFIX.length),
						},
					});
					return;
				}
				runners.get(value)?.();
			}}
		>
			<div className="flex items-center gap-2 border-b ps-3">
				<HugeiconsIcon
					icon={Search01Icon}
					aria-hidden
					className="size-4 shrink-0 text-muted-foreground"
				/>
				<CommandInput
					aria-label="Search pages, work items and actions"
					placeholder="Jump to a page, item or action…"
					className="border-b-0 ps-0 focus-visible:outline-none"
				/>
			</div>
			{issueSearchFailed && (
				<CommandStatus className="px-3 pt-2 text-xs text-muted-foreground">
					Work item search failed. Try again.
				</CommandStatus>
			)}
			<CommandEmpty className="px-3 py-6 empty:hidden text-center text-sm text-muted-foreground">
				{(state) =>
					state.empty && !(searching && issues.isFetching)
						? `Nothing matches “${state.query}”.`
						: null
				}
			</CommandEmpty>
			<CommandList className="max-h-[min(26rem,60dvh)]">
				{groups.map(
					([label, entries]) =>
						entries.length > 0 && (
							<CommandGroup key={label}>
								<CommandGroupLabel>{label}</CommandGroupLabel>
								{entries.map((entry) => (
									<CommandItem
										key={entry.value}
										value={entry.value}
										label={entry.label}
										keywords={entry.keywords}
										className="flex items-center gap-3"
									>
										<span className="min-w-0 flex-1 truncate">
											{entry.label}
										</span>
										{entry.detail && (
											<span className="shrink-0 truncate text-xs text-muted-foreground">
												{entry.detail}
											</span>
										)}
									</CommandItem>
								))}
							</CommandGroup>
						),
				)}
				{issueResults.length > 0 && (
					<CommandGroup>
						<CommandGroupLabel>Work items</CommandGroupLabel>
						{issueResults.map((issue) => (
							<CommandItem
								key={issue.id}
								value={`${ISSUE_PREFIX}${issue.id}`}
								label={issue.title}
								keywords={[issue.id]}
								className="flex items-center gap-3"
							>
								<StateDot color={issue.stateColor} title={issue.stateName} />
								<span className="min-w-0 flex-1 truncate">{issue.title}</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{issue.id}
								</span>
							</CommandItem>
						))}
					</CommandGroup>
				)}
			</CommandList>
		</Command>
	);
}
