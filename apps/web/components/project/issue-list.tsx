import {
	ArrowDown02Icon,
	ArrowUp02Icon,
	MoreHorizontal,
	Tag01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { Blocker, SubItemProgress as Progress } from "@smelp/api";
import type {
	CustomFieldValue,
	IssueCard,
	ProjectMember,
	tables,
} from "@smelp/db";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { createMenuController, MenuContextTrigger } from "@ui-sdk/react/menu";
import {
	createSelectController,
	type SelectController,
} from "@ui-sdk/react/select";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import {
	type MouseEvent as ReactMouseEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	useItemFieldShortcuts,
	useItemShortcuts,
} from "#/hooks/use-item-shortcuts";
import { itemTrailState } from "#/hooks/use-item-trail";
import {
	longListParts,
	useFocusedRow,
	useLongList,
} from "#/hooks/use-long-list";
import { currentUserQueryOptions } from "#/lib/auth";
import {
	type GroupBy,
	groupKeyOf,
	type IssueGroup,
} from "#/lib/board-grouping";
import type { CustomField } from "#/lib/data/custom-field";
import { type Label, useSetIssueLabels } from "#/lib/data/label";
import type { Release } from "#/lib/data/release";
import { useMoveBlocker } from "#/lib/data/state-move-permission";
import { useAllowedStates } from "#/lib/data/state-transitions";
import { formatDay, formatShortDay } from "#/lib/day";
import { isOverdue, localDay } from "#/lib/due-date";
import {
	fieldSortColumn,
	LIST_SORT_COLUMNS,
	type ListSort,
	type ListSortColumn,
	listSortAria,
	nextListSort,
	parseListSort,
	reverseListSort,
	type SortColumn,
	sortIssues,
} from "#/lib/issue-list-sort";
import {
	ISSUE_PRIORITY_INFO,
	type IssuePriority,
	isIssuePriority,
} from "#/lib/issue-priorities";
import type { Placement } from "#/lib/rank";
import { cn, initials } from "#/lib/utils";
import { AssigneeSelect } from "../issue/assignee-select";
import { BlockedMarker } from "../issue/blocked-marker";
import {
	ISSUE_PRIORITY_ITEMS,
	IssuePriorityIcon,
} from "../issue/issue-priority-icon";
import { DueDateProperty } from "../issue/issue-properties";
import { IssueTypeIcon } from "../issue/issue-type-icon";
import { ItemContextMenu } from "../issue/item-context-menu";
import { LabelsContent, labelListItems } from "../issue/label-select";
import { MoveBlockedHint } from "../issue/move-blocked-hint";
import { StateDot } from "../issue/state-dot";
import { SubItemProgress } from "../issue/sub-item-progress";
import { GroupLabel } from "../kanban/swimlane";
import { LabelChips, labelLookup } from "../label/label-chips";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectItemIcon,
	SelectTrigger,
	SelectValue,
} from "../ui/select";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../ui/table";

type ListSorting = {
	sort: ListSort | undefined;
	onChange: (sort: ListSort | undefined) => void;
};

export type IssueFieldChanges = {
	assignee?: string | null;
	priority?: IssuePriority;
	dueDate?: string | null;
};

// Top and bottom are the whole project's, so they hold whatever the filters hide.
type ListReorder = {
	firstId: string;
	lastId: string;
	onMove: (id: string, placement: Placement) => void;
};

// Which rows are picked for a bulk change, by item id.
export type ListSelection = {
	selected: ReadonlySet<string>;
	onChange: (selected: Set<string>) => void;
};

const COLUMNS: Record<ListSortColumn, { label: string; className?: string }> = {
	// Below sm the key moves under the title, so the title gets the room.
	key: { label: "Key", className: "hidden w-28 sm:table-cell lg:w-30" },
	title: { label: "Title" },
	state: { label: "State", className: "w-11 sm:w-16 lg:w-28" },
	assignee: { label: "Assignee", className: "w-10 sm:w-24 lg:w-32" },
	priority: {
		label: "Priority",
		className: "hidden w-20 sm:table-cell lg:w-22",
	},
	due: { label: "Due", className: "hidden w-24 sm:table-cell lg:w-32" },
};

const FIELD_COLUMN = "hidden w-28 sm:table-cell lg:w-36";

/** The id `shown` uses for the Fix release column, which no field id can be. */
export const FIX_RELEASE_COLUMN = "fixRelease";

/**
 * The project's custom fields, the ones shown as columns by id, in order, and
 * with `onShownChange` a menu to pick them. With `releases`, the menu also offers
 * a Fix release column, shown before the fields as FIX_RELEASE_COLUMN.
 */
export type ListCustomFields = {
	fields: CustomField[];
	shown: readonly string[];
	onShownChange?: (shown: string[]) => void;
	releases?: Release[];
};

const ABOVE_ROW_LINK = "relative z-10 cursor-pointer";
const CELL = "px-2 py-1";
// Cells holding a control drop their padding on phones, so a 44px touch target
// fits the column.
const CONTROL_CELL = "max-sm:px-0";
// A select trigger that reads as the cell's text until you point at it.
const CELL_TRIGGER =
	"h-6 w-full min-w-0 justify-center gap-1.5 border-transparent bg-transparent px-1 font-normal shadow-none hover:bg-accent after:hidden sm:-mx-1 sm:w-[calc(100%+0.5rem)] sm:justify-start";
// Fits the 44px touch target at every width.
const MOVE_COLUMN = "w-11";
const SELECT_COLUMN = "w-8 ps-2 pe-0";

// The row's link covers the row and would hide the cells' tooltips, so anything
// with a tooltip sits above the link and passes its clicks on. The cells'
// controls keep their clicks, since their popups open inside the row.
function followRowLink(event: ReactMouseEvent<HTMLTableRowElement>) {
	if (
		(event.target as Element).closest(
			"button, input, [role=menu], [role=listbox], [role=dialog], [role=checkbox]",
		)
	) {
		return;
	}
	const link = event.currentTarget.querySelector("a");
	if (link && !link.contains(event.target as Node)) {
		link.dispatchEvent(new MouseEvent("click", event.nativeEvent));
	}
}

function ColumnHeader({
	column,
	label,
	className,
	sorting,
}: {
	column: SortColumn;
	label: string;
	className?: string;
	sorting?: ListSorting;
}) {
	const headClassName = cn("h-8 text-xs", className);
	if (!sorting) {
		return <TableHead className={headClassName}>{label}</TableHead>;
	}

	const direction = listSortAria(sorting.sort, column);
	return (
		<TableHead aria-sort={direction} className={headClassName}>
			<Button
				variant="ghost"
				size="sm"
				className={cn(
					"-ms-2 gap-1 text-xs font-medium",
					direction === "none" ? "text-muted-foreground" : "text-foreground",
				)}
				onClick={() => sorting.onChange(nextListSort(sorting.sort, column))}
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

const RANK_ORDER = "rank";

// Below sm the header row is hidden, so this bar is the sort control there.
function CompactSortBar({
	sorting: { sort, onChange },
	columns,
}: {
	sorting: ListSorting;
	columns: { column: SortColumn; label: string }[];
}) {
	const labelOf = (column: SortColumn) =>
		columns.find((each) => each.column === column)?.label ?? "Field";
	const active = sort ? { sort, ...parseListSort(sort) } : undefined;
	const reverseLabel = active?.descending
		? "Sort ascending"
		: "Sort descending";
	return (
		<div className="-ms-2 mb-1 flex items-center gap-1 sm:hidden">
			<DropdownMenu>
				<DropdownMenuTrigger
					render={<Button variant="ghost" size="sm" className="text-xs" />}
				>
					{active ? `Sort: ${labelOf(active.column)}` : "Sort: Rank"}
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="min-w-40">
					<DropdownMenuGroup>
						<DropdownMenuLabel>Sort by</DropdownMenuLabel>
						<DropdownMenuRadioGroup
							value={active?.column ?? RANK_ORDER}
							onValueChange={(value) => {
								if (value === RANK_ORDER) return onChange(undefined);
								const column = value as SortColumn;
								if (column !== active?.column) {
									onChange(nextListSort(undefined, column));
								}
							}}
						>
							<DropdownMenuRadioItem value={RANK_ORDER} closeOnSelect>
								Rank
							</DropdownMenuRadioItem>
							{columns.map(({ column, label }) => (
								<DropdownMenuRadioItem
									key={column}
									value={column}
									closeOnSelect
								>
									{label}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			{active && (
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={reverseLabel}
					title={reverseLabel}
					onClick={() => onChange(reverseListSort(active.sort))}
				>
					<HugeiconsIcon
						icon={active.descending ? ArrowDown02Icon : ArrowUp02Icon}
						aria-hidden
					/>
				</Button>
			)}
		</div>
	);
}

function MoveMenu({
	issueId,
	above,
	below,
	reorder,
}: {
	issueId: string;
	above: string | undefined;
	below: string | undefined;
	reorder: ListReorder;
}) {
	const moves: Record<string, Placement | undefined> = {
		top: issueId === reorder.firstId ? undefined : { before: reorder.firstId },
		up: above ? { before: above } : undefined,
		down: below ? { after: below } : undefined,
		bottom: issueId === reorder.lastId ? undefined : { after: reorder.lastId },
	};
	return (
		<span className={ABOVE_ROW_LINK}>
			<DropdownMenu
				onAction={(value) => {
					const placement = moves[value];
					if (placement) reorder.onMove(issueId, placement);
				}}
			>
				<DropdownMenuTrigger
					render={
						<Button
							variant="ghost"
							size="icon-sm"
							className="size-6"
							aria-label={`Move ${issueId} in the backlog`}
						/>
					}
				>
					<HugeiconsIcon icon={MoreHorizontal} className="size-4" />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="min-w-40">
					<DropdownMenuItem value="top" disabled={!moves.top}>
						Move to top
					</DropdownMenuItem>
					<DropdownMenuItem value="up" disabled={!moves.up}>
						Move up
					</DropdownMenuItem>
					<DropdownMenuItem value="down" disabled={!moves.down}>
						Move down
					</DropdownMenuItem>
					<DropdownMenuItem value="bottom" disabled={!moves.bottom}>
						Move to bottom
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}

function StateSelect({
	issueId,
	item,
	value,
	states,
	stateById,
	onChange,
	controller,
}: {
	issueId: string;
	/** States its mover may not move this item to are disabled. */
	item: { projectId: string; assignee: string | null };
	value: string;
	states: tables["state"][];
	stateById: Map<string, tables["state"]>;
	onChange: (issueId: string, stateId: string) => void;
	controller: SelectController<string>;
}) {
	const current = stateById.get(value);
	const blocked = useMoveBlocker(item.projectId);
	const allowed = useAllowedStates(states, value);
	return (
		<span className={cn(ABOVE_ROW_LINK, "block")}>
			<Select
				items={allowed.map((s) => ({ label: s.name, value: s.id }))}
				value={value}
				onValueChange={(next) => {
					if (next != null && next !== value) onChange(issueId, next);
				}}
				controller={controller}
			>
				<SelectTrigger
					aria-label={`State of ${issueId}`}
					title={current?.name}
					className="h-6 w-full min-w-0 justify-center sm:-mx-1 sm:w-[calc(100%+0.5rem)] sm:justify-start border-transparent bg-transparent px-1 hover:bg-accent after:hidden"
				>
					<StateDot color={current?.color} />
					<SelectValue className="hidden truncate text-xs text-muted-foreground lg:inline" />
				</SelectTrigger>
				<SelectContent align="start" className="min-w-40">
					{allowed.map((s) => {
						const block = s.id === value ? null : blocked(s, item.assignee);
						return (
							<SelectItem
								key={s.id}
								value={s.id}
								disabled={block !== null}
								title={block?.reason}
							>
								<SelectItemIcon>
									<StateDot color={s.color} />
								</SelectItemIcon>
								{s.name}
								{block && <MoveBlockedHint hint={block.hint} />}
							</SelectItem>
						);
					})}
				</SelectContent>
			</Select>
		</span>
	);
}

function PrioritySelect({
	issueId,
	value,
	controller,
	onChange,
}: {
	issueId: string;
	value: IssuePriority;
	controller: SelectController<string>;
	onChange: (priority: IssuePriority) => void;
}) {
	const { label } = ISSUE_PRIORITY_INFO[value];
	return (
		<span className={cn(ABOVE_ROW_LINK, "block")}>
			<Select
				items={ISSUE_PRIORITY_ITEMS}
				value={value}
				onValueChange={(next) => {
					if (next !== value && isIssuePriority(next)) onChange(next);
				}}
				controller={controller}
			>
				<SelectTrigger
					aria-label={`Priority of ${issueId}: ${label}`}
					title={`${label} priority`}
					className={cn(CELL_TRIGGER, "text-xs")}
				>
					<IssuePriorityIcon priority={value} />
					<span
						className={cn(
							"hidden truncate lg:inline",
							value === "none" && "text-muted-foreground",
						)}
					>
						{value === "none" ? "No priority" : label}
					</span>
				</SelectTrigger>
				<SelectContent align="start" className="min-w-36">
					{ISSUE_PRIORITY_ITEMS.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							<SelectItemIcon>{item.icon}</SelectItemIcon>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</span>
	);
}

function DueDateText({
	dueDate,
	overdue,
}: {
	dueDate: string;
	overdue: boolean;
}) {
	return (
		<>
			{formatShortDay(dueDate)}
			{overdue && <span className="sr-only lg:not-sr-only"> · Overdue</span>}
		</>
	);
}

// The sidebar's date field in a popover, since the column is too narrow for it.
function DueDatePicker({
	issueId,
	dueDate,
	overdue,
	onChange,
}: {
	issueId: string;
	dueDate: string | null;
	overdue: boolean;
	onChange: (dueDate: string | null) => void;
}) {
	return (
		<span className={cn(ABOVE_ROW_LINK, "block")}>
			<Popover>
				<PopoverTrigger
					aria-label={`Due date of ${issueId}: ${dueDate ? formatDay(dueDate) : "None"}${overdue ? ", overdue" : ""}`}
					title={
						dueDate
							? `${formatDay(dueDate)}${overdue ? " · Overdue" : ""}`
							: "Set a due date"
					}
					render={
						<Button
							variant="ghost"
							size="xs"
							className={cn(
								"-mx-1 h-6 w-[calc(100%+0.5rem)] min-w-0 justify-start truncate px-1 font-normal text-muted-foreground",
								overdue && "font-medium text-destructive",
							)}
						/>
					}
				>
					{dueDate ? (
						<DueDateText dueDate={dueDate} overdue={overdue} />
					) : (
						<span className="text-muted-foreground/60">—</span>
					)}
				</PopoverTrigger>
				<PopoverContent align="start" className="w-auto p-2 text-sm">
					<DueDateProperty
						dueDate={dueDate}
						overdue={overdue}
						disabled={false}
						onChange={onChange}
					/>
				</PopoverContent>
			</Popover>
		</span>
	);
}

// The labels picker for a row, saved straight to the item. Its trigger shows
// the row's chips where there's room, and otherwise a tag icon that appears on
// hover, so empty rows stay quiet.
function RowLabelSelect({
	issueId,
	projectId,
	value,
	labels,
	controller,
}: {
	issueId: string;
	projectId: string;
	value: Label[];
	labels: Label[];
	controller: SelectController<string, true>;
}) {
	const { mutate: setLabels } = useSetIssueLabels({ issueId, projectId });
	const names = value.map((label) => label.name).join(", ");
	return (
		<span className={cn(ABOVE_ROW_LINK, "flex shrink-0")}>
			<Select
				multiple
				modal={false}
				presentation="auto"
				items={labelListItems(labels)}
				value={value.map((label) => label.id)}
				onValueChange={(next) => setLabels(next)}
				itemToLabel={(id) =>
					labels.find((label) => label.id === id)?.name ?? "Deleted label"
				}
				controller={controller}
			>
				<SelectTrigger
					aria-label={`Labels of ${issueId}: ${names || "No labels"}`}
					title={names || "Add labels"}
					className={cn(
						CELL_TRIGGER,
						"w-auto gap-1 px-1 sm:mx-0 sm:w-auto",
						value.length === 0 &&
							"text-muted-foreground group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-fine:opacity-0",
					)}
				>
					{value.length > 0 && (
						<LabelChips
							labels={value}
							max={2}
							className="hidden flex-nowrap lg:flex"
						/>
					)}
					<HugeiconsIcon
						icon={Tag01Icon}
						aria-hidden
						className={cn("size-3.5", value.length > 0 && "lg:hidden")}
					/>
				</SelectTrigger>
				<LabelsContent labels={labels} />
			</Select>
		</span>
	);
}

type RowField = "state" | "assignee" | "priority";

// I assigns the focused row's item to the signed-in user, when they're a member.
function AssignToMeShortcut({
	members,
	target,
	onAssign,
}: {
	members: ProjectMember[];
	target: () => string | null;
	onAssign: (issueId: string, assignee: string) => void;
}) {
	const { data: user } = useSuspenseQuery(currentUserQueryOptions);
	const me =
		user && members.some((member) => member.userId === user.id)
			? user.id
			: null;
	useItemFieldShortcuts({
		target,
		subject: "the focused item",
		onAssignToMe: me ? (id) => onAssign(id, me) : undefined,
	});
	return null;
}

// The board's items as a table, in backlog order unless `sorting` says
function ColumnPicker({
	fields,
	shown,
	onShownChange,
	offerFixRelease,
}: {
	fields: CustomField[];
	shown: readonly string[];
	onShownChange: (shown: string[]) => void;
	offerFixRelease: boolean;
}) {
	// Columns keep the menu's order, whichever was picked first.
	const order = [
		...(offerFixRelease ? [FIX_RELEASE_COLUMN] : []),
		...fields.map((field) => field.id),
	];
	const toggle = (column: string, checked: boolean) =>
		onShownChange(
			order.filter((id) => (id === column ? checked : shown.includes(id))),
		);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button variant="ghost" size="sm" className="ms-auto text-xs" />
				}
			>
				Columns
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-48">
				{offerFixRelease && (
					<DropdownMenuGroup>
						<DropdownMenuLabel>Planning</DropdownMenuLabel>
						<DropdownMenuCheckboxItem
							value={FIX_RELEASE_COLUMN}
							checked={shown.includes(FIX_RELEASE_COLUMN)}
							onCheckedChange={(checked) => toggle(FIX_RELEASE_COLUMN, checked)}
						>
							Fix release
						</DropdownMenuCheckboxItem>
					</DropdownMenuGroup>
				)}
				{fields.length > 0 && (
					<DropdownMenuGroup>
						<DropdownMenuLabel>Custom fields</DropdownMenuLabel>
						{fields.map((field) => (
							<DropdownMenuCheckboxItem
								key={field.id}
								value={field.id}
								checked={shown.includes(field.id)}
								onCheckedChange={(checked) => toggle(field.id, checked)}
							>
								{field.name}
							</DropdownMenuCheckboxItem>
						))}
					</DropdownMenuGroup>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** A custom field's value as the list shows it. */
export function customFieldText(
	field: Pick<CustomField, "type" | "options">,
	value: CustomFieldValue | undefined,
	memberName: (userId: string) => string | undefined,
): string {
	if (value === undefined) return "";
	const optionName = (id: string) =>
		field.options.find((option) => option.id === id)?.name ?? "";
	switch (field.type) {
		case "checkbox":
			return value === true ? "Yes" : "No";
		case "select":
			return optionName(String(value));
		case "multi_select":
			return Array.isArray(value)
				? value.map(optionName).filter(Boolean).join(", ")
				: "";
		case "person":
			return memberName(String(value)) ?? "Former member";
		case "date":
			return typeof value === "string" ? formatShortDay(value) : "";
		case "number":
			return typeof value === "number" ? value.toLocaleString() : "";
		default:
			return String(value);
	}
}

// otherwise. With `sorting`, the column headers change the order. With
// `reorder`, each row in backlog order has a menu to move it. With
// `onStateChange`, each row's state is a select, and with `onFieldChange` its
// assignee, priority and due date open pickers too, as do its labels, which
// save straight to the item, when the project has any. With `grouping`, the rows
// fall into sections, each under a header with its count. With
// `customFields`, the fields it names show as columns after the built-in ones,
// and its menu picks them. With `selection`,
// each row has a checkbox, shift-clicking one picks the range from the last one
// clicked, and the header's checkbox picks every row shown. J and K move focus
// between rows, Enter opens the focused row's item, S, A, P and L open its
// state, assignee, priority and labels, I assigns it to you and X picks it.
export function IssueList({
	issues,
	states,
	members,
	labels = [],
	workspaceId,
	sorting,
	reorder,
	onStateChange,
	onFieldChange,
	grouping,
	selection,
	customFields,
}: {
	issues: (IssueCard & {
		labelIds?: string[];
		blockedBy?: readonly Blocker[];
		subItems?: Progress | null;
		customFields?: Record<string, CustomFieldValue>;
		fixReleaseIds?: string[];
	})[];
	states: tables["state"][];
	members: ProjectMember[];
	labels?: Label[];
	workspaceId: string;
	sorting?: ListSorting;
	reorder?: ListReorder;
	onStateChange?: (issueId: string, stateId: string) => void;
	onFieldChange?: (issueId: string, changes: IssueFieldChanges) => void;
	grouping?: { by: GroupBy; groups: IssueGroup[] };
	selection?: ListSelection;
	customFields?: ListCustomFields;
}) {
	const fields = customFields?.fields ?? [];
	const releases = customFields?.releases ?? [];
	const offerFixRelease = releases.length > 0;
	const showFixRelease =
		offerFixRelease && (customFields?.shown ?? []).includes(FIX_RELEASE_COLUMN);
	const releaseNames = (ids: readonly string[] | undefined) =>
		releases
			.filter((release) => ids?.includes(release.id))
			.map((release) => release.name)
			.join(", ");
	const shownFields = (customFields?.shown ?? []).flatMap(
		(id) => fields.find((field) => field.id === id) ?? [],
	);
	const sortColumns: { column: SortColumn; label: string }[] = [
		...LIST_SORT_COLUMNS.map((column) => ({
			column,
			label: COLUMNS[column].label,
		})),
		...shownFields.map((field) => ({
			column: fieldSortColumn(field.id),
			label: field.name,
		})),
	];
	const rows = sortIssues(issues, sorting?.sort, { states, members, fields });
	// What the table shows, top first: each row with its neighbours for the move
	// menu, and the section headers when grouped. Moves stay within a section.
	type Entry =
		| { kind: "group"; key: string; group: IssueGroup; count: number }
		| {
				kind: "row";
				key: string;
				issue: (typeof rows)[number];
				above?: string;
				below?: string;
		  };
	const rowEntries = (sectionRows: typeof rows): Entry[] =>
		sectionRows.map((issue, index) => ({
			kind: "row",
			key: issue.id,
			issue,
			above: sectionRows[index - 1]?.id,
			below: sectionRows[index + 1]?.id,
		}));
	const entries: Entry[] = grouping
		? grouping.groups.flatMap((group) => {
				const sectionRows = rows.filter(
					(issue) => groupKeyOf(issue, grouping.by) === group.key,
				);
				if (sectionRows.length === 0) return [];
				return [
					{
						kind: "group" as const,
						key: `group:${group.key}`,
						group,
						count: sectionRows.length,
					},
					...rowEntries(sectionRows),
				];
			})
		: rowEntries(rows);
	const today = localDay();
	const moving = sorting?.sort === undefined ? reorder : undefined;
	const stateById = new Map(states.map((state) => [state.id, state]));
	const memberById = new Map(members.map((member) => [member.userId, member]));
	const labelsOf = labelLookup(labels);

	const scrollRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLTableSectionElement>(null);
	// Where the rows start in the scrolled area, below the sort bar and header.
	const [bodyTop, setBodyTop] = useState(0);
	useLayoutEffect(() => {
		const scroller = scrollRef.current;
		const body = bodyRef.current;
		if (!scroller || !body) return;
		const top =
			body.getBoundingClientRect().top -
			scroller.getBoundingClientRect().top +
			scroller.scrollTop;
		if (Math.abs(top - bodyTop) >= 1) setBodyTop(top);
	});
	const focus = useFocusedRow();
	// A row scrolled out of a long list isn't rendered, so it takes focus once
	// the scroll renders it.
	const pendingFocus = useRef<string | null>(null);
	const virtualizer = useLongList({
		ids: entries.map((entry) => entry.key),
		getScrollElement: () => scrollRef.current,
		estimateSize: 33,
		scrollMargin: bodyTop,
		pinned: () => [focus.focusedId(), pendingFocus.current],
	});

	const rowIds = entries.flatMap((entry) =>
		entry.kind === "row" ? [entry.key] : [],
	);
	const rowLink = (id: string) =>
		bodyRef.current
			?.querySelector(`[data-row-id="${CSS.escape(id)}"]`)
			?.querySelector<HTMLAnchorElement>("a") ?? null;
	const focusedRowId = () => {
		const active = document.activeElement;
		if (!active || !bodyRef.current?.contains(active)) return null;
		return active.closest<HTMLElement>("[data-row-id]")?.dataset.rowId ?? null;
	};
	const focusRow = (id: string) => {
		const link = rowLink(id);
		if (link) {
			link.focus();
			return;
		}
		pendingFocus.current = id;
		virtualizer?.scrollToIndex(entries.findIndex((entry) => entry.key === id));
	};
	useLayoutEffect(() => {
		const id = pendingFocus.current;
		const link = id ? rowLink(id) : null;
		if (link) {
			pendingFocus.current = null;
			link.focus();
		}
	});
	// Each row's pickers. Opened from here, one hands focus back to its row's
	// link when it closes, rather than to its select: typing on a focused select
	// would pick an option.
	const [pickers] = useState(() => new Map<string, SelectController<string>>());
	const picker = (id: string, field: RowField) => {
		const key = `${field}:${id}`;
		let controller = pickers.get(key);
		if (!controller) {
			controller = createSelectController();
			pickers.set(key, controller);
		}
		return controller;
	};
	const openByKey = (field: RowField) => (id: string) => {
		picker(id, field).open();
	};
	// Labels pick many, so their pickers are a kind of their own.
	const [labelPickers] = useState(
		() => new Map<string, SelectController<string, true>>(),
	);
	const labelPicker = (id: string) => {
		let controller = labelPickers.get(id);
		if (!controller) {
			controller = createSelectController<string, true>();
			labelPickers.set(id, controller);
		}
		return controller;
	};
	const canLabel = onFieldChange !== undefined && labels.length > 0;
	const [contextMenu] = useState(() => createMenuController<string>());
	useItemShortcuts({
		ids: rowIds,
		focusedId: focusedRowId,
		lastFocusedId: focus.focusedId,
		focus: focusRow,
		isOnLink: () => {
			const id = focusedRowId();
			return id !== null && document.activeElement === rowLink(id);
		},
		onState: onStateChange ? openByKey("state") : undefined,
	});
	useItemFieldShortcuts({
		enabled: onFieldChange !== undefined,
		target: focusedRowId,
		subject: "the focused item",
		onAssignee: openByKey("assignee"),
		onPriority: openByKey("priority"),
		onLabels: canLabel ? (id) => labelPicker(id).open() : undefined,
	});

	// Where a shift-click's range starts: the row last picked or unpicked.
	const anchor = useRef<string | null>(null);
	const select = (id: string, picked: boolean, range = false) => {
		if (!selection) return;
		const next = new Set(selection.selected);
		const from = anchor.current ? rowIds.indexOf(anchor.current) : -1;
		const to = rowIds.indexOf(id);
		const ids =
			range && from !== -1 && to !== -1
				? rowIds.slice(Math.min(from, to), Math.max(from, to) + 1)
				: [id];
		for (const each of ids) {
			if (picked) next.add(each);
			else next.delete(each);
		}
		anchor.current = id;
		selection.onChange(next);
	};
	useShortcut(
		selection ? "x" : null,
		() => {
			const id = focusedRowId();
			if (id) select(id, !selection?.selected.has(id));
		},
		{ description: "Select the focused item" },
	);

	if (rows.length === 0) return null;

	const pickedCount = selection
		? rowIds.filter((id) => selection.selected.has(id)).length
		: 0;
	const columnCount =
		LIST_SORT_COLUMNS.length +
		shownFields.length +
		(showFixRelease ? 1 : 0) +
		(moving ? 1 : 0) +
		(selection ? 1 : 0);
	const memberName = (userId: string) => memberById.get(userId)?.displayName;
	const renderEntry = (entry: Entry, index: number) => {
		if (entry.kind === "row") return renderRow(entry, index);
		return (
			<TableRow
				key={entry.key}
				ref={virtualizer?.measureElement}
				data-index={index}
				className="bg-muted/40 hover:bg-muted/40"
			>
				<TableCell
					colSpan={columnCount}
					className="px-2 py-1.5 text-xs font-medium"
				>
					<span className="flex items-center gap-2">
						{grouping && (
							<GroupLabel
								group={entry.group}
								groupBy={grouping.by}
								member={
									entry.group.value
										? memberById.get(entry.group.value)
										: undefined
								}
							/>
						)}
						<span className="text-muted-foreground tabular-nums">
							{entry.count}
						</span>
					</span>
				</TableCell>
			</TableRow>
		);
	};

	const renderRow = (
		{ issue, above, below }: Extract<Entry, { kind: "row" }>,
		index: number,
	) => {
		const state = stateById.get(issue.state);
		const assignee = issue.assignee
			? memberById.get(issue.assignee)
			: undefined;
		const overdue = isOverdue(issue.dueDate, state?.group, today);
		return (
			<MenuContextTrigger
				key={issue.id}
				controller={contextMenu}
				payload={issue.id}
				render={
					<TableRow
						ref={virtualizer?.measureElement}
						data-index={index}
						data-row-id={issue.id}
						className="group relative bg-row transition-colors duration-150 last:border-0 hover:bg-row-hover"
						onClick={followRowLink}
					/>
				}
			>
				{selection && (
					<TableCell className={cn(SELECT_COLUMN, "py-1")}>
						<span className={cn(ABOVE_ROW_LINK, "flex")}>
							<Checkbox
								aria-label={`Select ${issue.id}`}
								checked={selection.selected.has(issue.id)}
								onCheckedChange={(checked, details) =>
									select(
										issue.id,
										checked === true,
										details.event?.shiftKey === true,
									)
								}
							/>
						</span>
					</TableCell>
				)}
				<TableCell className={cn(COLUMNS.key.className, CELL)}>
					<span className="flex min-w-0 items-center gap-1.5">
						<IssueTypeIcon
							type={issue.type}
							projectId={issue.projectId}
							className={ABOVE_ROW_LINK}
						/>
						<span className="truncate text-xs font-semibold text-foreground/70">
							{issue.id}
						</span>
					</span>
				</TableCell>
				<TableCell className={CELL}>
					{/* On phones the title takes the first line and the rest wraps under it. */}
					<span className="flex min-w-0 items-center gap-1.5 max-sm:flex-wrap max-sm:gap-y-0.5">
						<span className="flex min-w-0 items-center gap-1.5 sm:hidden">
							<IssueTypeIcon
								type={issue.type}
								projectId={issue.projectId}
								className={ABOVE_ROW_LINK}
							/>
							<span className="truncate text-xs font-semibold text-foreground/70">
								{issue.id}
							</span>
						</span>
						{issue.priority !== "none" && (
							<IssuePriorityIcon
								priority={issue.priority}
								className={cn(ABOVE_ROW_LINK, "sm:hidden")}
							/>
						)}
						{/* Its overlay covers the whole row, which is the touch target. */}
						<Link
							to="/$id/browse/$issueId"
							params={{ id: workspaceId, issueId: issue.id }}
							state={itemTrailState(rowIds)}
							data-compact
							className="truncate outline-none max-sm:order-first max-sm:basis-full after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
						>
							{issue.title}
						</Link>
						<BlockedMarker
							blockers={issue.blockedBy}
							className={ABOVE_ROW_LINK}
						/>
						<SubItemProgress
							progress={issue.subItems}
							className={ABOVE_ROW_LINK}
						/>
						{canLabel ? (
							<RowLabelSelect
								issueId={issue.id}
								projectId={issue.projectId}
								value={labelsOf(issue.labelIds ?? [])}
								labels={labels}
								controller={labelPicker(issue.id)}
							/>
						) : (
							<LabelChips
								labels={labelsOf(issue.labelIds ?? [])}
								max={2}
								className={cn(
									ABOVE_ROW_LINK,
									"hidden shrink-0 flex-nowrap lg:flex",
								)}
							/>
						)}
						{issue.dueDate && (
							<span
								className={cn(
									ABOVE_ROW_LINK,
									"ms-auto shrink-0 text-xs text-muted-foreground sm:hidden",
									overdue && "font-medium text-destructive",
								)}
								title={`${formatDay(issue.dueDate)}${overdue ? " · Overdue" : ""}`}
							>
								{formatShortDay(issue.dueDate)}
								{overdue && <span className="sr-only"> · Overdue</span>}
							</span>
						)}
					</span>
				</TableCell>
				<TableCell className={cn(COLUMNS.state.className, CELL, CONTROL_CELL)}>
					{onStateChange ? (
						<StateSelect
							issueId={issue.id}
							item={issue}
							value={issue.state}
							states={states}
							stateById={stateById}
							onChange={onStateChange}
							controller={picker(issue.id, "state")}
						/>
					) : (
						<span
							className={cn(
								ABOVE_ROW_LINK,
								"flex w-fit max-w-full items-center gap-2",
							)}
							title={state?.name}
						>
							<StateDot color={state?.color} />
							<span className="hidden truncate text-xs text-muted-foreground lg:inline">
								{state?.name}
							</span>
						</span>
					)}
				</TableCell>
				<TableCell
					className={cn(COLUMNS.assignee.className, CELL, CONTROL_CELL)}
				>
					{onFieldChange ? (
						<span className={cn(ABOVE_ROW_LINK, "block")}>
							<AssigneeSelect
								value={issue.assignee}
								members={members}
								label={`Assignee of ${issue.id}`}
								className={cn(
									CELL_TRIGGER,
									"text-xs",
									!issue.assignee && "text-muted-foreground",
								)}
								nameClassName="hidden lg:inline"
								controller={picker(issue.id, "assignee")}
								onChange={(assignee) => onFieldChange(issue.id, { assignee })}
							/>
						</span>
					) : (
						<span
							className={cn(
								ABOVE_ROW_LINK,
								"flex w-fit max-w-full items-center gap-2",
							)}
							title={
								assignee ? `Assigned to ${assignee.displayName}` : "Unassigned"
							}
						>
							{assignee ? (
								<>
									<Avatar size="sm">
										<AvatarImage src={assignee.image ?? undefined} alt="" />
										<AvatarFallback>
											{initials(assignee.displayName)}
										</AvatarFallback>
									</Avatar>
									<span className="hidden truncate text-xs lg:inline">
										{assignee.displayName}
									</span>
								</>
							) : (
								<span className="hidden text-xs text-muted-foreground lg:inline">
									Unassigned
								</span>
							)}
						</span>
					)}
				</TableCell>
				<TableCell className={cn(COLUMNS.priority.className, CELL)}>
					{onFieldChange ? (
						<PrioritySelect
							issueId={issue.id}
							value={issue.priority}
							controller={picker(issue.id, "priority")}
							onChange={(priority) => onFieldChange(issue.id, { priority })}
						/>
					) : (
						issue.priority !== "none" && (
							<span className="flex min-w-0 items-center gap-1.5 text-xs">
								<IssuePriorityIcon priority={issue.priority} />
								<span className="hidden truncate lg:inline">
									{ISSUE_PRIORITY_INFO[issue.priority].label}
								</span>
							</span>
						)
					)}
				</TableCell>
				<TableCell className={cn(COLUMNS.due.className, CELL)}>
					{onFieldChange ? (
						<DueDatePicker
							issueId={issue.id}
							dueDate={issue.dueDate}
							overdue={overdue}
							onChange={(dueDate) => onFieldChange(issue.id, { dueDate })}
						/>
					) : (
						issue.dueDate && (
							<span
								className={cn(
									ABOVE_ROW_LINK,
									"block w-fit max-w-full truncate text-xs text-muted-foreground",
									overdue && "font-medium text-destructive",
								)}
								title={`${formatDay(issue.dueDate)}${overdue ? " · Overdue" : ""}`}
							>
								<DueDateText dueDate={issue.dueDate} overdue={overdue} />
							</span>
						)
					)}
				</TableCell>
				{showFixRelease && (
					<TableCell className={cn(FIELD_COLUMN, CELL)}>
						<span
							className={cn(
								ABOVE_ROW_LINK,
								"block w-fit max-w-full truncate text-xs text-muted-foreground",
							)}
							title={
								releaseNames(issue.fixReleaseIds)
									? `Fix release: ${releaseNames(issue.fixReleaseIds)}`
									: undefined
							}
						>
							{releaseNames(issue.fixReleaseIds)}
						</span>
					</TableCell>
				)}
				{shownFields.map((field) => {
					const text = customFieldText(
						field,
						issue.customFields?.[field.id],
						memberName,
					);
					return (
						<TableCell key={field.id} className={cn(FIELD_COLUMN, CELL)}>
							<span
								className={cn(
									ABOVE_ROW_LINK,
									"block w-fit max-w-full truncate text-xs text-muted-foreground",
								)}
								title={text ? `${field.name}: ${text}` : undefined}
							>
								{text}
							</span>
						</TableCell>
					);
				})}
				{moving && (
					<TableCell className={cn(MOVE_COLUMN, CELL, "px-0 text-center")}>
						<MoveMenu
							issueId={issue.id}
							above={above}
							below={below}
							reorder={moving}
						/>
					</TableCell>
				)}
			</MenuContextTrigger>
		);
	};

	return (
		<div
			ref={scrollRef}
			// Room below the last row for the bulk action bar that floats there.
			className={cn(
				"min-h-0 flex-1 overflow-y-auto p-4",
				pickedCount > 0 && "pb-24",
			)}
		>
			<ItemContextMenu
				controller={contextMenu}
				issue={(id) => rows.find((issue) => issue.id === id)}
				workspaceId={workspaceId}
				states={states}
				members={members}
				labels={labels}
				onMove={onStateChange}
				onFieldChange={onFieldChange}
			/>
			{onFieldChange && (
				<AssignToMeShortcut
					members={members}
					target={focusedRowId}
					onAssign={(id, assignee) => onFieldChange(id, { assignee })}
				/>
			)}
			{(sorting ||
				(customFields?.onShownChange &&
					(fields.length > 0 || offerFixRelease))) && (
				<div className="flex items-center gap-1">
					{sorting && (
						<CompactSortBar sorting={sorting} columns={sortColumns} />
					)}
					{customFields?.onShownChange &&
						(fields.length > 0 || offerFixRelease) && (
							<ColumnPicker
								fields={fields}
								shown={customFields.shown}
								onShownChange={customFields.onShownChange}
								offerFixRelease={offerFixRelease}
							/>
						)}
				</div>
			)}
			<div className="overflow-hidden rounded-md border">
				<Table
					aria-label="Work items"
					className="table-fixed sm:min-w-[34rem] lg:min-w-[44rem]"
				>
					<TableHeader className="hidden bg-muted/60 sm:table-header-group">
						<TableRow>
							{selection && (
								<TableHead className={cn("h-8", SELECT_COLUMN)}>
									<span className="flex">
										<Checkbox
											aria-label="Select all shown items"
											checked={
												pickedCount === 0
													? false
													: pickedCount === rowIds.length
														? true
														: "indeterminate"
											}
											onCheckedChange={(checked) =>
												selection.onChange(
													new Set(checked === true ? rowIds : []),
												)
											}
										/>
									</span>
								</TableHead>
							)}
							{sortColumns.flatMap(({ column, label }, index) => [
								// The Fix release column sits between the built-in columns
								// and the custom fields, and doesn't sort.
								index === LIST_SORT_COLUMNS.length && showFixRelease && (
									<TableHead
										key={FIX_RELEASE_COLUMN}
										className={cn("h-8 text-xs", FIELD_COLUMN)}
									>
										Fix release
									</TableHead>
								),
								<ColumnHeader
									key={column}
									column={column}
									label={label}
									className={
										column in COLUMNS
											? COLUMNS[column as ListSortColumn].className
											: FIELD_COLUMN
									}
									sorting={sorting}
								/>,
							])}
							{sortColumns.length === LIST_SORT_COLUMNS.length &&
								showFixRelease && (
									<TableHead className={cn("h-8 text-xs", FIELD_COLUMN)}>
										Fix release
									</TableHead>
								)}
							{moving && (
								<TableHead className={cn("h-8", MOVE_COLUMN)}>
									<span className="sr-only">Move</span>
								</TableHead>
							)}
						</TableRow>
					</TableHeader>
					<TableBody ref={bodyRef} onFocus={focus.onFocus}>
						{virtualizer
							? longListParts(virtualizer).map((part) =>
									part.kind === "gap" ? (
										<tr
											key={part.key}
											aria-hidden
											style={{ height: part.size }}
										/>
									) : (
										renderEntry(entries[part.item.index], part.item.index)
									),
								)
							: entries.map(renderEntry)}
					</TableBody>
				</Table>
			</div>
		</div>
	);
}
