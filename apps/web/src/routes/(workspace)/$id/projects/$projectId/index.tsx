import { DragDropProvider } from "@dnd-kit/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { createMenuController } from "@ui-sdk/react/menu";
import { useEffect, useRef, useState } from "react";
import { openCreateIssueDialog } from "#/components/issue/create-issue-dialog-store";
import { ItemContextMenu } from "#/components/issue/item-context-menu";
import { BoardFilterBar } from "#/components/kanban/board-filters";
import { CardFieldMenus } from "#/components/kanban/card-field-menus";
import { IssueItem } from "#/components/kanban/issue-item";
import { StateColumn, sumPoints } from "#/components/kanban/state-column";
import { GroupLabel, Swimlane } from "#/components/kanban/swimlane";
import { useBoardKeyboard } from "#/components/kanban/use-board-keyboard";
import { useMoveIssue } from "#/components/kanban/use-move-issue";
import { labelLookup } from "#/components/label/label-chips";
import { ArchivedBanner } from "#/components/project/archived-banner";
import { BulkActionBar } from "#/components/project/bulk-action-bar";
import { ExportMenu } from "#/components/project/export-menu";
import { ReportButton, TriageButton } from "#/components/project/intake";
import { IssueCalendar } from "#/components/project/issue-calendar";
import { FIX_RELEASE_COLUMN, IssueList } from "#/components/project/issue-list";
import { ProjectHeader } from "#/components/project/project-header";
import { SaveViewButton } from "#/components/saved-view/saved-view-dialog";
import { toast } from "#/components/ui/toast";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	CURRENT_CYCLE,
	effectiveBoardFilters,
	isFiltered,
	matchesFilters,
	parseBoardSearch,
	rememberBoardSearch,
	withKnownFields,
} from "#/lib/board-filters";
import {
	groupChange,
	groupedFieldId,
	groupKeyOf,
	type IssueGroup,
	issueGroups,
} from "#/lib/board-grouping";
import { useCollapsedStates } from "#/lib/collapsed-states";
import { customFieldsQueryOptions } from "#/lib/data/custom-field";
import { cyclesQueryOptions } from "#/lib/data/cycle";
import { issuesQueryOptions } from "#/lib/data/issue";
import { issueTypesQueryOptions } from "#/lib/data/issue-type";
import { labelsQueryOptions } from "#/lib/data/label";
import { modulesQueryOptions } from "#/lib/data/module";
import { projectQueryOptions } from "#/lib/data/project";
import {
	ensureProjectAccessData,
	projectMembersQueryOptions,
	useProjectAccess,
} from "#/lib/data/project-members";
import { releasesQueryOptions } from "#/lib/data/release";
import { statesQueryOptions } from "#/lib/data/state";
import { useCreateBlocker } from "#/lib/data/state-choices";
import { useMoveBlocker } from "#/lib/data/state-move-permission";
import { useCanMove } from "#/lib/data/state-transitions";
import { isOverdue, localDay } from "#/lib/due-date";
import { parseListSort, sortedFieldId } from "#/lib/issue-list-sort";
import { type Columns, columnsOf, moveCard, placementIn } from "#/lib/rank";

export const Route = createFileRoute("/(workspace)/$id/projects/$projectId/")({
	component: RouteComponent,
	validateSearch: parseBoardSearch,
	loader: async ({ context: { queryClient }, params: { projectId } }) => {
		await Promise.all([
			queryClient.ensureQueryData(statesQueryOptions({ projectId })),
			queryClient.ensureQueryData(issueTypesQueryOptions({ projectId })),
			queryClient.ensureQueryData(issuesQueryOptions({ projectId })),
			ensureProjectAccessData(queryClient, projectId),
			queryClient.ensureQueryData(modulesQueryOptions({ projectId })),
			queryClient.ensureQueryData(cyclesQueryOptions({ projectId })),
			queryClient.ensureQueryData(labelsQueryOptions({ projectId })),
			queryClient.ensureQueryData(customFieldsQueryOptions({ projectId })),
			queryClient.ensureQueryData(releasesQueryOptions({ projectId })),
		]);
	},
});

function RouteComponent() {
	const { projectId, id: workspaceId } = Route.useParams();
	const { data: project } = useSuspenseQuery(
		projectQueryOptions({ projectId }),
	);
	usePageTitle(project.name);
	const search = Route.useSearch();
	const { data: fields } = useSuspenseQuery(
		customFieldsQueryOptions({ projectId }),
	);
	const fieldIds = fields.map((field) => field.id);
	// A deleted field's filter, grouping, sort or column is dropped, not applied.
	const isKnownField = (id: string | null) =>
		id === null || fieldIds.includes(id);
	const {
		view,
		sort: urlSort,
		group: urlGroup,
		columns: urlColumns,
		...urlFilters
	} = search;
	const groupBy =
		urlGroup && isKnownField(groupedFieldId(urlGroup)) ? urlGroup : undefined;
	const sort =
		urlSort && isKnownField(sortedFieldId(parseListSort(urlSort).column))
			? urlSort
			: undefined;
	const fieldColumns = urlColumns?.filter(
		(id) => id === FIX_RELEASE_COLUMN || fieldIds.includes(id),
	);
	const navigate = Route.useNavigate();

	useEffect(() => {
		rememberBoardSearch(projectId, search);
	}, [projectId, search]);

	const { data: states } = useSuspenseQuery(statesQueryOptions({ projectId }));
	const { data: issueTypes } = useSuspenseQuery(
		issueTypesQueryOptions({ projectId }),
	);
	const { data: issues } = useSuspenseQuery(issuesQueryOptions({ projectId }));
	const { data: members } = useSuspenseQuery(
		projectMembersQueryOptions({ projectId }),
	);
	const { data: modules } = useSuspenseQuery(
		modulesQueryOptions({ projectId }),
	);
	const { data: cycles } = useSuspenseQuery(cyclesQueryOptions({ projectId }));
	const { data: labels } = useSuspenseQuery(labelsQueryOptions({ projectId }));
	const { data: releases } = useSuspenseQuery(
		releasesQueryOptions({ projectId }),
	);
	const currentCycleId =
		cycles.find((cycle) => cycle.status === "current")?.id ?? null;
	const filters = effectiveBoardFilters(
		withKnownFields(urlFilters, fieldIds),
		project.boardOpensOnCurrentCycle === 1,
		currentCycleId !== null,
	);

	const isArchived = project.archivedAt !== null;
	// Guests can look but not move cards, and nobody moves them while archived.
	const { canWrite, canComment, user } = useProjectAccess(projectId);
	const [collapsedStates, toggleCollapsedState] = useCollapsedStates(
		user?.id,
		projectId,
	);

	const moveIssue = useMoveIssue(projectId);
	// Who may move a card into a state, by the state's own setting.
	const moveBlocked = useMoveBlocker(projectId);
	// Who may create an item in a state: one they'd be the assignee of, at best.
	const createBlocked = useCreateBlocker(projectId);

	const today = localDay();
	const visibleIssues = issues.filter((issue) =>
		matchesFilters(issue, filters, { today, states, currentCycleId }),
	);
	const visibleStates = filters.state
		? states.filter((state) => state.id === filters.state)
		: states;
	const shownIssues = visibleIssues.filter((issue) =>
		visibleStates.some((state) => state.id === issue.state),
	);
	const shownCount = shownIssues.length;

	// Rows picked in the list for a bulk change. Only the rows shown count, so a
	// filter never leaves hidden items picked.
	const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
	const selectedIds = shownIssues
		.filter((issue) => picked.has(issue.id))
		.map((issue) => issue.id);

	// Grouped, each group is a swimlane of state columns, and each of its
	// columns is a drop target of its own: a cell. Ungrouped, a cell is a state.
	const groups: IssueGroup[] | null = groupBy
		? issueGroups(visibleIssues, groupBy, {
				members,
				modules,
				issues,
				fields,
			})
		: null;
	const cellId = (group: IssueGroup | null, stateId: string) =>
		group ? `${group.key}:${stateId}` : stateId;
	const cells = new Map<string, { stateId: string; group: IssueGroup | null }>(
		(groups ?? [null]).flatMap((group) =>
			visibleStates.map(
				(state) =>
					[cellId(group, state.id), { stateId: state.id, group }] as const,
			),
		),
	);
	const [closedLanes, setClosedLanes] = useState<ReadonlySet<string>>(
		() => new Set(),
	);

	// While a card is dragged, the columns show where it would land.
	const [dragColumns, setDragColumns] = useState<Columns | null>(null);
	const dragColumnsRef = useRef<Columns | null>(null);
	const pickedUpColumns = useRef<Columns | null>(null);
	// The card being dragged, so columns that won't take it say why.
	const canMoveTo = useCanMove(projectId);
	const [dragId, setDragId] = useState<string | null>(null);
	// Why a state won't take the card, or null: the project's allowed moves
	// first, then who may move items into the state.
	const dropRefusal = (cardId: string, stateId: string): string | null => {
		const issue = issues.find((item) => item.id === cardId);
		const state = states.find((item) => item.id === stateId);
		if (!issue || !state || issue.state === stateId) return null;
		if (!canMoveTo(issue.state, stateId)) return "Can't move here";
		return moveBlocked(state, issue.assignee)?.hint ?? null;
	};
	const refusesDrop = (stateId: string) =>
		dragId === null ? null : dropRefusal(dragId, stateId);
	const showDragColumns = (next: Columns | null) => {
		dragColumnsRef.current = next;
		setDragColumns(next);
	};
	const stateIds = visibleStates.map((state) => state.id);
	const columns: Columns =
		dragColumns ??
		(groups && groupBy
			? Object.fromEntries(
					groups.flatMap((group) =>
						Object.entries(
							columnsOf(
								visibleIssues.filter(
									(issue) => groupKeyOf(issue, groupBy) === group.key,
								),
								stateIds,
							),
						).map(([stateId, ids]) => [cellId(group, stateId), ids]),
					),
				)
			: columnsOf(visibleIssues, stateIds));
	const issueById = new Map(issues.map((issue) => [issue.id, issue]));
	const memberById = new Map(members.map((member) => [member.userId, member]));
	const labelsOf = labelLookup(labels);
	// Filtering to a state must show it, whatever was collapsed.
	const isCollapsed = (stateId: string) =>
		!filters.state && collapsedStates.has(stateId);
	const isCellCollapsed = (id: string) => {
		const cell = cells.get(id);
		return cell ? isCollapsed(cell.stateId) : false;
	};
	// The field change that moves the item into the cell's swimlane, if any.
	const laneChange = (
		issue: (typeof issues)[number],
		cell: { group: IssueGroup | null },
	) =>
		groupBy &&
		cell.group &&
		cell.group.key !== groupKeyOf(issue, groupBy) &&
		// An item can't be its own parent.
		!(groupBy === "parent" && cell.group.value === issue.id)
			? groupChange(groupBy, cell.group.value)
			: undefined;
	const firstIssue = issues[0];
	const lastIssue = issues.at(-1);
	// Every card shown, in board order: lane by lane, then column by column.
	const boardOrder = (groups ?? [null])
		.filter((group) => !group || !closedLanes.has(group.key))
		.flatMap((group) =>
			visibleStates
				.filter((state) => !isCollapsed(state.id))
				.flatMap((state) => columns[cellId(group, state.id)] ?? []),
		);
	// I assigns a card to you, when you're a member who can change it.
	const me =
		user && members.some((member) => member.userId === user.id)
			? user.id
			: null;
	const keyboard = useBoardKeyboard({
		enabled: view !== "list" && view !== "calendar",
		order: boardOrder,
		canMove: canWrite,
		onAssignToMe: me
			? (id) => {
					if (issueById.get(id)?.assignee !== me) {
						moveIssue({ id, assignee: me });
					}
				}
			: undefined,
	});

	const [cardMenu] = useState(() => createMenuController<string>());

	const renderColumn = (
		state: (typeof states)[number],
		group: IssueGroup | null,
	) => {
		const id = cellId(group, state.id);
		return (
			<StateColumn
				key={id}
				// A lane holds only part of the state's items, so its count can't be
				// held against the state's WIP limit.
				state={group ? { ...state, wipLimit: null } : state}
				dropId={id}
				refusesDrop={refusesDrop(state.id)}
				inLane={group !== null}
				collapsed={isCollapsed(state.id)}
				onToggleCollapsed={
					filters.state ? undefined : () => toggleCollapsedState(state.id)
				}
				// A new item would land in the state but not the swimlane's group.
				onCreate={
					canWrite && !group
						? () =>
								openCreateIssueDialog({
									workspaceId,
									projectId,
									projectName: project.name,
									destination: {
										kind: "state",
										id: state.id,
										name: state.name,
									},
								})
						: undefined
				}
				createBlocked={createBlocked(state, user?.id ?? null)}
				cardIds={columns[id] ?? []}
				pinnedCardId={keyboard.pinnedCard}
				points={sumPoints(
					columns[id] ?? [],
					(cardId) => issueById.get(cardId)?.estimate,
				)}
				renderCard={(cardId, index) => {
					const issue = issueById.get(cardId);
					if (!issue) return null;
					return (
						<IssueItem
							issue={issue}
							column={id}
							index={index}
							workspaceId={workspaceId}
							draggable={canWrite}
							overdue={isOverdue(issue.dueDate, state.group, today)}
							states={states}
							onMove={(stateId) => {
								moveIssue({ id: issue.id, state: stateId });
								keyboard.moved(issue.id, stateId);
							}}
							moveMenu={keyboard.moveMenu(issue.id)}
							contextMenu={cardMenu}
							assignee={
								issue.assignee ? memberById.get(issue.assignee) : undefined
							}
							labels={labelsOf(issue.labelIds)}
							blockedBy={issue.blockedBy}
							subItems={issue.subItems}
							trail={boardOrder}
						/>
					);
				}}
			/>
		);
	};

	return (
		<div className="flex h-full w-full min-h-0 flex-col overflow-hidden">
			<ProjectHeader
				workspaceId={workspaceId}
				projectId={projectId}
				view={view ?? "board"}
			/>
			{isArchived && <ArchivedBanner className="mx-4 mt-3" />}
			<BoardFilterBar
				filters={filters}
				onChange={(next) =>
					navigate({
						search: {
							...next,
							view,
							sort,
							group: groupBy,
							columns: fieldColumns,
						},
						replace: true,
					})
				}
				groupBy={groupBy}
				// The calendar places items by day, so it has no groups.
				onGroupByChange={
					view === "calendar"
						? undefined
						: (group) =>
								navigate({ search: { ...search, group }, replace: true })
				}
				members={members}
				states={states}
				types={issueTypes}
				modules={modules}
				cycles={cycles}
				labels={labels}
				releases={releases}
				fields={fields}
				shownCount={shownCount}
				opensOnCurrentCycle={project.boardOpensOnCurrentCycle === 1}
				totalCount={issues.length}
				actions={
					<>
						{canWrite && (
							<TriageButton
								projectId={projectId}
								intakeOn={project.intake === 1}
							/>
						)}
						{/* Members add work items directly; everyone else may report. */}
						{!canWrite && !isArchived && project.intake === 1 && (
							<ReportButton
								projectId={projectId}
								signedIn={user != null}
								visitorsAllowed={project.anonymousIntake === 1}
							/>
						)}
						<ExportMenu
							projectId={projectId}
							shownKeys={shownIssues.map((issue) => issue.id)}
							filtered={isFiltered(filters)}
						/>
						{/* Anyone in the project, guests too, may keep views of their own. */}
						{canComment && (
							<SaveViewButton
								workspaceId={workspaceId}
								projectId={projectId}
								search={search}
								canShare={canWrite}
							/>
						)}
					</>
				}
			/>
			{isFiltered(filters) && shownCount === 0 && (
				<p className="px-4 pt-3 text-sm text-muted-foreground">
					{filters.cycle === CURRENT_CYCLE && !currentCycleId ? (
						<>
							No cycle is running right now.{" "}
							<Link
								to="/$id/projects/$projectId/cycles"
								params={{ id: workspaceId, projectId }}
								className="underline underline-offset-3"
							>
								See cycles
							</Link>
						</>
					) : (
						"No work items match these filters."
					)}
				</p>
			)}
			{view === "calendar" ? (
				<IssueCalendar
					issues={shownIssues}
					states={states}
					workspaceId={workspaceId}
					today={today}
					onDueDateChange={
						canWrite ? (id, dueDate) => moveIssue({ id, dueDate }) : undefined
					}
				/>
			) : view === "list" ? (
				<div className="relative flex min-h-0 flex-1 flex-col">
					<IssueList
						issues={visibleIssues}
						states={visibleStates}
						members={members}
						labels={labels}
						workspaceId={workspaceId}
						grouping={groups && groupBy ? { by: groupBy, groups } : undefined}
						onStateChange={
							canWrite ? (id, state) => moveIssue({ id, state }) : undefined
						}
						onFieldChange={
							canWrite
								? (id, changes) => moveIssue({ id, ...changes })
								: undefined
						}
						reorder={
							canWrite && firstIssue && lastIssue
								? {
										firstId: firstIssue.id,
										lastId: lastIssue.id,
										onMove: (id, placement) => moveIssue({ id, ...placement }),
									}
								: undefined
						}
						sorting={{
							sort,
							onChange: (next) =>
								navigate({ search: { ...search, sort: next }, replace: true }),
						}}
						selection={
							canWrite ? { selected: picked, onChange: setPicked } : undefined
						}
						customFields={{
							fields,
							releases,
							shown: fieldColumns ?? [],
							onShownChange: (next) =>
								navigate({
									search: {
										...search,
										columns: next.length > 0 ? next : undefined,
									},
									replace: true,
								}),
						}}
					/>
					{canWrite && selectedIds.length > 0 && (
						<BulkActionBar
							projectId={projectId}
							selected={selectedIds}
							shownCount={shownCount}
							onSelectAll={() =>
								setPicked(new Set(shownIssues.map((issue) => issue.id)))
							}
							onClear={() => setPicked(new Set())}
							states={states}
							members={members}
							labels={labels}
							cycles={cycles}
							modules={modules}
						/>
					)}
				</div>
			) : (
				<DragDropProvider
					onDragStart={(event) => {
						pickedUpColumns.current = columns;
						showDragColumns(columns);
						const id = event.operation.source?.id;
						setDragId(id == null ? null : String(id));
					}}
					onDragOver={(event) => {
						// The columns follow the card through React, not by moving DOM nodes.
						event.preventDefault();
						const { source, target } = event.operation;
						const current = dragColumnsRef.current;
						// A collapsed column shows no cards, so the card can't be shown in it.
						if (
							!source ||
							!target ||
							!current ||
							isCellCollapsed(String(target.id))
						) {
							return;
						}
						const next = moveCard(
							current,
							String(source.id),
							String(target.id),
						);
						// A column that won't take the card (the project's allowed moves, or
						// who may move into it) keeps it out, and puts it back where it was
						// picked up, so dropping there does nothing.
						const landing = placementIn(next, String(source.id));
						const into = landing && cells.get(landing.stateId);
						if (into && dropRefusal(String(source.id), into.stateId)) {
							const pickedUp = pickedUpColumns.current;
							if (pickedUp && current !== pickedUp) showDragColumns(pickedUp);
							return;
						}
						if (next !== current) showDragColumns(next);
					}}
					onDragEnd={(event) => {
						const dropped = dragColumnsRef.current;
						showDragColumns(null);
						setDragId(null);
						const issueId = event.operation.source?.id;
						if (event.canceled || !canWrite || !dropped || !issueId) return;

						const issue = issueById.get(String(issueId));
						const targetId = String(event.operation.target?.id);
						const target = cells.get(targetId);
						// Dropped on a column or on a card in one.
						const droppedOn = placementIn(dropped, targetId);
						const into =
							target ?? (droppedOn ? cells.get(droppedOn.stateId) : undefined);
						if (issue && into && !canMoveTo(issue.state, into.stateId)) {
							const name = (id: string) =>
								states.find((state) => state.id === id)?.name;
							toast({
								type: "error",
								description: `This project doesn't allow moving a work item from "${name(issue.state)}" to "${name(into.stateId)}".`,
							});
							return;
						}
						const intoState =
							issue && into && into.stateId !== issue.state
								? states.find((state) => state.id === into.stateId)
								: undefined;
						const blocked =
							issue && intoState
								? moveBlocked(intoState, issue.assignee)
								: null;
						if (blocked) {
							toast({ type: "error", description: blocked.reason });
							return;
						}
						if (issue && target && isCollapsed(target.stateId)) {
							if (dropRefusal(issue.id, target.stateId)) return;
							const change = laneChange(issue, target);
							if (issue.state !== target.stateId || change) {
								moveIssue({
									id: issue.id,
									state:
										issue.state === target.stateId ? undefined : target.stateId,
									...change,
								});
							}
							return;
						}
						const pickedUp = pickedUpColumns.current;
						const before = pickedUp && placementIn(pickedUp, String(issueId));
						const after = placementIn(dropped, String(issueId));
						const cell = after && cells.get(after.stateId);
						if (!issue || !before || !after || !cell) return;
						if (dropRefusal(issue.id, cell.stateId)) return;
						if (
							after.stateId === before.stateId &&
							after.index === before.index
						) {
							return;
						}

						moveIssue({
							id: issue.id,
							state: cell.stateId === issue.state ? undefined : cell.stateId,
							...laneChange(issue, cell),
							...after.placement,
						});
					}}
				>
					<div
						ref={keyboard.boardRef}
						className="relative flex min-h-0 w-full flex-1"
					>
						<ItemContextMenu
							controller={cardMenu}
							issue={(id) => issueById.get(id)}
							workspaceId={workspaceId}
							states={states}
							members={members}
							labels={labels}
							onMove={
								canWrite ? (id, state) => moveIssue({ id, state }) : undefined
							}
							onFieldChange={
								canWrite
									? (id, changes) => moveIssue({ id, ...changes })
									: undefined
							}
						/>
						{canWrite && (
							<CardFieldMenus
								menus={keyboard.fieldMenus}
								issue={(id) => issueById.get(id)}
								members={members}
								labels={labels}
								currentUserId={user?.id}
								onChange={(id, changes) => moveIssue({ id, ...changes })}
							/>
						)}
						{project.backgroundImage && (
							<img
								src={project.backgroundImage}
								alt=""
								aria-hidden
								className="pointer-events-none absolute inset-0 size-full object-cover opacity-15 select-none mask-t-from-[calc(100%-10rem)] dark:opacity-10"
							/>
						)}
						{groups && groupBy ? (
							<div className="relative h-full min-h-0 w-full flex-1 overflow-auto p-4">
								<div className="flex w-max min-w-full flex-col gap-3">
									{groups.map((group) => {
										const open = !closedLanes.has(group.key);
										const count = visibleStates.reduce(
											(sum, state) =>
												sum + (columns[cellId(group, state.id)]?.length ?? 0),
											0,
										);
										return (
											<Swimlane
												key={group.key}
												name={group.label}
												label={
													<GroupLabel
														group={group}
														groupBy={groupBy}
														member={
															group.value
																? memberById.get(group.value)
																: undefined
														}
													/>
												}
												count={count}
												open={open}
												onOpenChange={(next) =>
													setClosedLanes((closed) => {
														const ids = new Set(closed);
														if (next) ids.delete(group.key);
														else ids.add(group.key);
														return ids;
													})
												}
											>
												<div className="flex gap-3 pt-1 pb-2 sm:gap-8">
													{visibleStates.map((state) =>
														renderColumn(state, group),
													)}
												</div>
											</Swimlane>
										);
									})}
								</div>
							</div>
						) : (
							<div className="relative flex h-full min-h-0 w-full flex-1 gap-3 overflow-x-auto p-4 pointer-coarse:snap-x pointer-coarse:snap-proximity pointer-coarse:scroll-px-4 pointer-coarse:overscroll-x-contain sm:gap-8">
								{visibleStates.map((state) => renderColumn(state, null))}
							</div>
						)}
					</div>
				</DragDropProvider>
			)}
		</div>
	);
}
