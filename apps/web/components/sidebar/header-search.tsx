import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ORPCError } from "@orpc/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	Autocomplete,
	AutocompleteContent,
	AutocompleteEmpty,
	AutocompleteGroup,
	AutocompleteGroupLabel,
	AutocompleteInput,
	AutocompleteItem,
	AutocompleteList,
	AutocompleteStatus,
} from "@ui-sdk/react/autocomplete";
import { useShortcut, useShortcutHint } from "@ui-sdk/react/shortcuts";
import { useRef, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "#/components/ui/avatar";
import { Button } from "#/components/ui/button";
import { useDebounce } from "#/hooks/use-debounce";
import {
	recentIssuesQueryOptions,
	searchIssuesQueryOptions,
} from "#/lib/data/issue";
import { workspaceIssueTypesQueryOptions } from "#/lib/data/issue-type";
import { projectsQueryOptions } from "#/lib/data/project";
import { workspaceMembersQueryOptions } from "#/lib/data/workspace-members";
import { readRecentIssues } from "#/lib/recent-issues";
import { searchTokenSuggestions } from "#/lib/search-tokens";
import { initials } from "#/lib/utils";
import { useWorkspaceViewer } from "#/lib/workspace-viewer";
import { StateDot } from "../issue/state-dot";

// Matches the server's cap, so a full page of results means there may be more.
const RESULT_LIMIT = 50;
// Prefixes a filter suggestion's value, which no work item key starts with.
const SUGGESTION = "filter:";

type IssueResult = Awaited<
	ReturnType<
		NonNullable<ReturnType<typeof searchIssuesQueryOptions>["queryFn"]>
	>
>[number];

function IssueOption({
	issue,
	workspaceId,
}: {
	// Recent items come without a match.
	issue: Omit<IssueResult, "match"> & Partial<Pick<IssueResult, "match">>;
	workspaceId: string;
}) {
	return (
		<AutocompleteItem
			value={issue.id}
			label={issue.title}
			render={
				<Link
					to="/$id/browse/$issueId"
					params={{ id: workspaceId, issueId: issue.id }}
				/>
			}
			className="flex items-center gap-3"
		>
			<StateDot color={issue.stateColor} title={issue.stateName} />
			<span className="min-w-0 flex-1">
				<span className="block truncate text-sm font-medium">
					{issue.title}
				</span>
				<span className="block truncate text-xs text-muted-foreground">
					{issue.id} in {issue.projectName}, {issue.stateName}
					{issue.projectArchived && " · Archived"}
				</span>
				{issue.match && "snippet" in issue.match && (
					<span className="block truncate text-xs text-muted-foreground">
						<span className="font-medium">
							{issue.match.field === "comment" ? "Comment" : "Description"}:
						</span>{" "}
						{issue.match.snippet}
					</span>
				)}
			</span>
			{issue.assigneeName && (
				<Avatar
					size="sm"
					title={`Assigned to ${issue.assigneeName}`}
					label={`Assigned to ${issue.assigneeName}`}
				>
					<AvatarImage src={issue.assigneeImage ?? undefined} alt="" />
					<AvatarFallback>{initials(issue.assigneeName)}</AvatarFallback>
				</Avatar>
			)}
		</AutocompleteItem>
	);
}

export function HeaderSearch({ workspaceId }: { workspaceId: string }) {
	const userId = useWorkspaceViewer().user?.id;
	const [text, setText] = useState("");
	const [open, setOpen] = useState(false);
	const [recentIds, setRecentIds] = useState<string[]>([]);
	const inputRef = useRef<HTMLInputElement>(null);
	const highlighted = useRef<string | null>(null);
	const navigate = useNavigate();
	const focusSearch = () => inputRef.current?.focus();
	// The full results page, which can also save the search.
	const openResults = () => {
		const q = text.trim();
		setText("");
		setOpen(false);
		inputRef.current?.blur();
		navigate({ to: "/$id/search", params: { id: workspaceId }, search: { q } });
	};
	useShortcut("/", focusSearch, { description: "Search work items" });
	// On layouts like German QWERTZ "/" is Shift+7, and ui-sdk only matches "/"
	// without Shift. US Shift+/ reports "?", so this doesn't fire there.
	useShortcut("shift+/", focusSearch);
	const hint = useShortcutHint("/");
	const query = useDebounce(text, 250).trim();
	// Checks the typed text too, so clearing the box doesn't wait for the debounce.
	const tooShort = query.length < 2 || text.trim().length < 2;
	const showRecent = text.trim() === "";
	const { data, isFetching, isError, error } = useQuery({
		...searchIssuesQueryOptions({ workspaceId, query }),
		placeholderData: keepPreviousData,
	});
	const results = tooShort || isError ? [] : (data ?? []);
	const members = useQuery({
		...workspaceMembersQueryOptions({ workspaceId }),
		enabled: open,
	});
	const projects = useQuery({
		...projectsQueryOptions({ workspaceId }),
		enabled: open,
	});
	const types = useQuery({
		...workspaceIssueTypesQueryOptions({ workspaceId }),
		enabled: open,
	});
	const suggestions = searchTokenSuggestions(text, {
		members: (members.data ?? []).map((member) => member.displayName),
		projects: (projects.data ?? []).map((project) => project.id),
		types: [...new Set((types.data ?? []).map((type) => type.name))],
	});
	const isSuggestion = (value: string | null) =>
		value?.startsWith(SUGGESTION) ?? false;
	const recent = useQuery(
		recentIssuesQueryOptions({
			workspaceId,
			ids: recentIds,
			enabled: open && showRecent,
		}),
	);
	const recentIssues = showRecent ? (recent.data ?? []) : [];
	const searchFailed = !tooShort && isError;
	// The server explains a filter it can't use, like an unknown label.
	const refusal =
		error instanceof ORPCError && error.code === "BAD_REQUEST"
			? error.message
			: null;

	return (
		<search className="relative w-full min-w-0">
			<Autocomplete
				value={text}
				onValueChange={(value, details) => {
					const chosen =
						details.reason === "item-press" &&
						!isSuggestion(highlighted.current);
					setText(chosen ? "" : value);
					// Left focused, the box would take the next "/" as text.
					if (chosen) inputRef.current?.blur();
				}}
				open={open}
				onOpenChange={(next, details) => {
					// A completed filter leaves the box open to keep typing.
					if (
						!next &&
						details.reason === "item-press" &&
						isSuggestion(highlighted.current)
					) {
						return details.cancel();
					}
					if (next) setRecentIds(readRecentIssues(userId, workspaceId));
					setOpen(next);
				}}
				onHighlight={(value) => {
					highlighted.current = value;
				}}
				openOnFocus
				filter={false}
				status={
					searchFailed ? "error" : !tooShort && isFetching ? "loading" : "idle"
				}
			>
				<HugeiconsIcon
					icon={Search01Icon}
					aria-hidden
					className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
				/>
				<AutocompleteInput
					ref={inputRef}
					type="search"
					aria-label="Search work items"
					aria-keyshortcuts={hint.ariaKeyshortcuts}
					placeholder="Search work items"
					className="peer h-8 w-full ps-8 text-sm md:pe-8"
					onKeyDown={(event) => {
						// Enter with no result picked opens every result.
						if (
							event.key === "Enter" &&
							highlighted.current === null &&
							text.trim().length >= 2
						) {
							event.preventDefault();
							openResults();
						}
					}}
				/>
				{text === "" && (
					<kbd
						aria-hidden
						className="pointer-events-none absolute end-2 top-1/2 -translate-y-1/2 peer-focus:hidden max-md:hidden"
					>
						{hint.text}
					</kbd>
				)}
				<AutocompleteContent
					collisionPadding={16}
					className="w-(--anchor-width) min-w-[min(20rem,calc(100vw-2rem))]"
				>
					<AutocompleteStatus>
						{(state) =>
							state.status === "error"
								? refusal === null
									? "Search failed. Try again."
									: // Half-typed filters are refused until a suggestion completes them.
										suggestions.length > 0
										? ""
										: refusal
								: recentIssues.length > 0 ||
										(showRecent && recent.isLoading) ||
										suggestions.length > 0
									? ""
									: tooShort
										? "Type at least two characters, an ID like WEB-12, or a filter like assignee:me."
										: state.loading
											? "Searching…"
											: results.length >= RESULT_LIMIT
												? `The ${RESULT_LIMIT} best matches. A longer search narrows it down.`
												: ""
						}
					</AutocompleteStatus>
					<AutocompleteEmpty>
						{(state) =>
							state.empty &&
							!tooShort &&
							!state.loading &&
							!searchFailed &&
							suggestions.length === 0
								? `No work items match “${query}”.`
								: null
						}
					</AutocompleteEmpty>
					<AutocompleteList className="max-h-[min(28rem,70dvh)] overflow-y-auto">
						{suggestions.length > 0 && (
							<AutocompleteGroup>
								<AutocompleteGroupLabel>Filters</AutocompleteGroupLabel>
								{suggestions.map((suggestion) => (
									<AutocompleteItem
										key={suggestion.token}
										value={`${SUGGESTION}${suggestion.text}`}
										label={suggestion.text}
										className="font-mono text-sm"
									>
										{suggestion.token}
									</AutocompleteItem>
								))}
							</AutocompleteGroup>
						)}
						{recentIssues.length > 0 && (
							<AutocompleteGroup>
								<AutocompleteGroupLabel>Recent</AutocompleteGroupLabel>
								{recentIssues.map((issue) => (
									<IssueOption
										key={issue.id}
										issue={issue}
										workspaceId={workspaceId}
									/>
								))}
							</AutocompleteGroup>
						)}
						{results.map((issue) => (
							<IssueOption
								key={issue.id}
								issue={issue}
								workspaceId={workspaceId}
							/>
						))}
					</AutocompleteList>
					{!tooShort && (
						<div className="border-t p-1">
							<Button
								variant="ghost"
								size="sm"
								className="w-full justify-start text-xs"
								onClick={openResults}
							>
								<HugeiconsIcon icon={Search01Icon} aria-hidden />
								All results for “{query}”
							</Button>
						</div>
					)}
				</AutocompleteContent>
			</Autocomplete>
		</search>
	);
}
