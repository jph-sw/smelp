import {
	ArrowDown02Icon,
	ArrowUp02Icon,
	Mail01Icon,
	Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ORPCError } from "@orpc/client";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { StateDot } from "#/components/issue/state-dot";
import { SaveSearchButton } from "#/components/saved-search/saved-search-dialog";
import { SubscribeDialog } from "#/components/saved-search/subscribe-dialog";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { usePageTitle } from "#/hooks/use-page-title";
import { instanceStatusQueryOptions } from "#/lib/data/instance";
import { searchIssuesQueryOptions } from "#/lib/data/issue";
import {
	type SavedSearch,
	savedSearchesQueryOptions,
} from "#/lib/data/saved-search";
import {
	nextSearchSort,
	parseSearchSort,
	type SearchSort,
	type SearchSortColumn,
	searchSortAria,
	sortSearchResults,
} from "#/lib/search-results-sort";
import { cn, formatRelativeTime } from "#/lib/utils";
import {
	requireMemberViewer,
	useWorkspaceAccess,
} from "#/lib/workspace-viewer";

// Matches the server's cap, so a full page of results means there may be more.
const RESULT_LIMIT = 50;

// "order", not "sort": search params of every route share one type, and the
// board's "sort" takes other columns.
type SearchPageSearch = { q?: string; order?: SearchSort };

export const Route = createFileRoute("/(workspace)/$id/search")({
	component: RouteComponent,
	validateSearch: (search: Record<string, unknown>): SearchPageSearch => ({
		q: typeof search.q === "string" && search.q !== "" ? search.q : undefined,
		order: parseSearchSort(search.order),
	}),
	// Search runs as a member: what someone reads from outside isn't searchable.
	beforeLoad: ({ context: { viewer }, params: { id }, location }) =>
		requireMemberViewer(viewer, id, location.href),
});

function ColumnHeader({
	column,
	label,
	sort,
	className,
}: {
	column: SearchSortColumn;
	label: string;
	sort: SearchSort | undefined;
	className?: string;
}) {
	const direction = searchSortAria(sort, column);
	return (
		<TableHead aria-sort={direction} className={cn("h-8 text-xs", className)}>
			<Button
				variant="ghost"
				size="sm"
				className={cn(
					"-ms-2 gap-1 text-xs font-medium",
					direction === "none" ? "text-muted-foreground" : "text-foreground",
				)}
				render={
					<Link
						from={Route.fullPath}
						search={(prev) => ({
							...prev,
							order: nextSearchSort(sort, column),
						})}
						replace
					/>
				}
			>
				{label}
				{direction !== "none" && (
					<HugeiconsIcon
						icon={direction === "ascending" ? ArrowUp02Icon : ArrowDown02Icon}
						aria-hidden
						className="size-3"
					/>
				)}
			</Button>
		</TableHead>
	);
}

function SearchForm({ query }: { query: string }) {
	const navigate = Route.useNavigate();
	const [text, setText] = useState(query);
	return (
		<search className="min-w-0 flex-1">
			<form
				className="relative"
				onSubmit={(event) => {
					event.preventDefault();
					const q = text.trim();
					navigate({ search: (prev) => ({ ...prev, q: q || undefined }) });
				}}
			>
				<HugeiconsIcon
					icon={Search01Icon}
					aria-hidden
					className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
				/>
				<Input
					type="search"
					aria-label="Search query"
					placeholder="Text, a key like WEB-12, or filters like type:bug is:open"
					maxLength={200}
					value={text}
					onValueChange={(value) => setText(value)}
					className="ps-8 font-mono text-sm"
				/>
			</form>
		</search>
	);
}

function SubscribeButton({
	workspaceId,
	search,
}: {
	workspaceId: string;
	search: SavedSearch;
}) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button
				variant="outline"
				className="shrink-0"
				onClick={() => setOpen(true)}
			>
				<HugeiconsIcon icon={Mail01Icon} />
				{search.subscription ? "Subscribed" : "Subscribe"}
			</Button>
			<SubscribeDialog
				workspaceId={workspaceId}
				search={search}
				open={open}
				onOpenChange={setOpen}
			/>
		</>
	);
}

function RouteComponent() {
	const { id: workspaceId } = Route.useParams();
	const { q = "", order: sort } = Route.useSearch();
	const { canWrite } = useWorkspaceAccess();
	const query = q.trim();
	const results = useQuery(searchIssuesQueryOptions({ workspaceId, query }));
	const { data: savedSearches = [] } = useQuery(
		savedSearchesQueryOptions({ workspaceId }),
	);
	const saved = query
		? savedSearches.find((search) => search.query === query)
		: undefined;
	const { data: status } = useQuery(instanceStatusQueryOptions);
	const title = saved?.name ?? "Search";
	usePageTitle(query ? `${title}: ${query}` : title);

	const tooShort = query.length < 2;
	// The server explains a filter it can't use, like an unknown label.
	const refusal =
		results.error instanceof ORPCError && results.error.code === "BAD_REQUEST"
			? results.error.message
			: null;
	const rows = tooShort ? [] : sortSearchResults(results.data ?? [], sort);

	return (
		<div className="mx-auto w-full max-w-5xl space-y-4 p-4 sm:p-8">
			<h1 className="text-xl font-medium [overflow-wrap:anywhere]">{title}</h1>
			<div className="flex flex-wrap items-center gap-2">
				{/* Keyed by the query, so opening another saved search refills it. */}
				<SearchForm key={query} query={query} />
				{query && (
					<SaveSearchButton
						workspaceId={workspaceId}
						query={query}
						canShare={canWrite}
					/>
				)}
				{saved && status?.emailEnabled && (
					<SubscribeButton workspaceId={workspaceId} search={saved} />
				)}
			</div>
			<p role="status" className="text-sm text-muted-foreground">
				{tooShort
					? "Type at least two characters, a key like WEB-12, or a filter like assignee:me, then press Enter."
					: results.isPending
						? "Searching…"
						: results.isError
							? (refusal ?? "Search failed. Try again.")
							: rows.length === 0
								? `No work items match “${query}”.`
								: rows.length >= RESULT_LIMIT
									? `The ${RESULT_LIMIT} best matches. A narrower search finds the rest.`
									: rows.length === 1
										? "1 work item"
										: `${rows.length} work items`}
			</p>
			{rows.length > 0 && (
				<Table>
					<TableHeader>
						<TableRow>
							<ColumnHeader column="key" label="Key" sort={sort} />
							<ColumnHeader column="title" label="Title" sort={sort} />
							<ColumnHeader
								column="project"
								label="Project"
								sort={sort}
								className="max-sm:hidden"
							/>
							<ColumnHeader column="state" label="State" sort={sort} />
							<ColumnHeader
								column="assignee"
								label="Assignee"
								sort={sort}
								className="max-md:hidden"
							/>
							<ColumnHeader
								column="updated"
								label="Updated"
								sort={sort}
								className="max-md:hidden"
							/>
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((issue) => (
							<TableRow key={issue.id}>
								<TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground">
									{issue.id}
								</TableCell>
								<TableCell className="max-w-0 w-full">
									<Link
										to="/$id/browse/$issueId"
										params={{ id: workspaceId, issueId: issue.id }}
										className="block truncate font-medium hover:underline"
										title={issue.title}
									>
										{issue.title}
									</Link>
								</TableCell>
								<TableCell className="whitespace-nowrap max-sm:hidden">
									{issue.projectName}
									{issue.projectArchived && (
										<span className="text-muted-foreground"> · Archived</span>
									)}
								</TableCell>
								<TableCell className="whitespace-nowrap">
									<span className="flex items-center gap-2">
										<StateDot color={issue.stateColor} />
										{issue.stateName}
									</span>
								</TableCell>
								<TableCell className="whitespace-nowrap max-md:hidden">
									{issue.assigneeName ?? (
										<span className="text-muted-foreground">No one</span>
									)}
								</TableCell>
								<TableCell className="whitespace-nowrap text-muted-foreground max-md:hidden">
									{formatRelativeTime(issue.updatedAt)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</div>
	);
}
