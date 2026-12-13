import {
	AutoScroller,
	Cursor,
	Feedback,
	PointerActivationConstraints,
	PreventSelection,
} from "@dnd-kit/dom";
import {
	DragDropProvider,
	PointerSensor,
	useDraggable,
	useDroppable,
} from "@dnd-kit/react";
import { ArrowLeft01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { IssueCard, tables } from "@smelp/db";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
	type CalendarMode,
	calendarWeeks,
	itemsByDay,
	shiftAnchor,
} from "#/lib/calendar";
import { STATE_GROUP_ITEMS, type StateGroup } from "#/lib/data/state";
import { formatDay } from "#/lib/day";
import { isOverdue } from "#/lib/due-date";
import { cn } from "#/lib/utils";
import { IssueTypeIcon } from "../issue/issue-type-icon";
import { Button } from "../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

const GROUP_COLOR: Record<StateGroup, string> = {
	backlog: "bg-muted-foreground/40",
	unstarted: "bg-sky-500",
	started: "bg-amber-500",
	completed: "bg-emerald-500",
	cancelled: "bg-muted-foreground/20",
};

// A month cell fits this many items; more collapse to "+N more".
const MONTH_CELL_ITEMS = 3;

const sensors = [
	PointerSensor.configure({
		// The item is a link, so mouse drags start on distance and a click still
		// navigates. Touch waits for a press, so the page can still scroll.
		activationConstraints: (event) =>
			event.pointerType === "touch"
				? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
				: [new PointerActivationConstraints.Distance({ value: 5 })],
	}),
];

// dnd-kit's defaults minus Accessibility, which would turn each item link into a
// button. A dropped item remounts in its new day, so it skips the drop animation.
const plugins = [
	AutoScroller,
	Cursor,
	Feedback.configure({ dropAnimation: null }),
	PreventSelection,
];

const monthTitle = (day: string) =>
	new Intl.DateTimeFormat(undefined, {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	}).format(new Date(`${day}T00:00:00Z`));

const weekdayName = (day: string) =>
	new Intl.DateTimeFormat(undefined, {
		weekday: "short",
		timeZone: "UTC",
	}).format(new Date(`${day}T00:00:00Z`));

type ItemProps = {
	issue: IssueCard;
	group: StateGroup | undefined;
	stateName: string | undefined;
	overdue: boolean;
	workspaceId: string;
};

function ItemLink({
	issue,
	group,
	stateName,
	overdue,
	workspaceId,
	ref,
	dragging = false,
}: ItemProps & {
	ref?: (element: Element | null) => void;
	dragging?: boolean;
}) {
	const finished = group === "completed" || group === "cancelled";
	return (
		<Link
			ref={ref}
			to="/$id/browse/$issueId"
			params={{ id: workspaceId, issueId: issue.id }}
			title={`${issue.id} ${issue.title} · ${stateName ?? ""}${overdue ? " · Overdue" : ""}`}
			data-dragging={dragging || undefined}
			data-overdue={overdue || undefined}
			className={cn(
				"flex min-w-0 items-center gap-1.5 rounded-sm border bg-card px-1.5 py-0.5 text-xs shadow-raised outline-none hover:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring data-dragging:opacity-60 data-overdue:border-destructive/60 pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]",
				finished && "text-muted-foreground",
			)}
		>
			<span
				aria-hidden
				className={cn(
					"h-3 w-1 shrink-0 rounded-full",
					GROUP_COLOR[group ?? "backlog"],
				)}
			/>
			<IssueTypeIcon type={issue.type} projectId={issue.projectId} />
			<span
				className={cn(
					"min-w-0 truncate",
					group === "cancelled" && "line-through",
				)}
			>
				{issue.title}
			</span>
			{overdue && (
				<span className="ms-auto shrink-0 font-medium text-destructive">
					<span aria-hidden>!</span>
					<span className="sr-only">Overdue</span>
				</span>
			)}
		</Link>
	);
}

function CalendarItem({
	draggable,
	...props
}: ItemProps & { draggable: boolean }) {
	const { ref, isDragging } = useDraggable({
		id: props.issue.id,
		type: "calendar-item",
		disabled: !draggable,
	});
	return <ItemLink {...props} ref={ref} dragging={isDragging} />;
}

function DayCell({
	day,
	mode,
	inMonth,
	isToday,
	items,
	canDrag,
	itemProps,
}: {
	day: string;
	mode: CalendarMode;
	inMonth: boolean;
	isToday: boolean;
	items: IssueCard[];
	canDrag: boolean;
	itemProps: (issue: IssueCard) => ItemProps;
}) {
	const { ref, isDropTarget } = useDroppable({
		id: day,
		accept: "calendar-item",
	});
	const fits =
		mode === "week" || items.length <= MONTH_CELL_ITEMS
			? items.length
			: MONTH_CELL_ITEMS - 1;
	const hidden = items.length - fits;
	const label = formatDay(day);

	return (
		<li
			ref={ref}
			aria-label={`${label}, ${items.length === 1 ? "1 work item" : `${items.length} work items`}`}
			data-day={day}
			data-drop-target={isDropTarget || undefined}
			className={cn(
				"flex min-w-0 flex-col gap-1 border-e border-b p-1 transition-colors duration-150 data-drop-target:bg-foreground/5 [&:nth-child(7n)]:border-e-0",
				mode === "month" ? "min-h-28" : "min-h-80",
				!inMonth && "bg-muted/40",
			)}
		>
			<time
				dateTime={day}
				className={cn(
					"flex size-6 items-center justify-center self-end rounded-full text-xs tabular-nums",
					inMonth ? "text-foreground" : "text-muted-foreground",
					isToday && "bg-primary font-medium text-primary-foreground",
				)}
			>
				{Number(day.slice(8))}
			</time>
			<ul className="flex min-w-0 flex-col gap-1">
				{items.slice(0, fits).map((issue) => (
					<li key={issue.id} className="min-w-0">
						<CalendarItem {...itemProps(issue)} draggable={canDrag} />
					</li>
				))}
			</ul>
			{hidden > 0 && (
				<Popover>
					<PopoverTrigger
						render={
							<Button
								variant="ghost"
								size="xs"
								className="justify-start text-muted-foreground"
							/>
						}
					>
						+{hidden} more
					</PopoverTrigger>
					<PopoverContent align="start" className="w-64 p-2">
						<p className="text-xs font-medium text-muted-foreground">{label}</p>
						<ul className="flex flex-col gap-1">
							{items.map((issue) => (
								<li key={issue.id} className="min-w-0">
									<ItemLink {...itemProps(issue)} />
								</li>
							))}
						</ul>
					</PopoverContent>
				</Popover>
			)}
		</li>
	);
}

/**
 * The work items on a month or week calendar, by due date. Dragging an item to
 * another day changes its due date.
 */
export function IssueCalendar({
	issues,
	states,
	workspaceId,
	today,
	onDueDateChange,
}: {
	issues: IssueCard[];
	states: tables["state"][];
	workspaceId: string;
	today: string;
	/** Without it, items can't be dragged. */
	onDueDateChange?: (id: string, dueDate: string) => void;
}) {
	const [mode, setMode] = useState<CalendarMode>("month");
	const [anchor, setAnchor] = useState(today);
	const weeks = calendarWeeks(mode, anchor);
	const first = weeks[0]?.[0] ?? anchor;
	const last = weeks.at(-1)?.at(-1) ?? anchor;
	const byDay = itemsByDay(issues);
	const undated = issues.filter((issue) => !issue.dueDate).length;
	const stateById = new Map(states.map((state) => [state.id, state]));
	const issueById = new Map(issues.map((issue) => [issue.id, issue]));

	const itemProps = (issue: IssueCard): ItemProps => {
		const state = stateById.get(issue.state);
		return {
			issue,
			group: state?.group as StateGroup | undefined,
			stateName: state?.name,
			overdue: isOverdue(issue.dueDate, state?.group, today),
			workspaceId,
		};
	};

	const title =
		mode === "month"
			? monthTitle(anchor)
			: `${formatDay(first)} – ${formatDay(last)}`;

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
			<div className="flex flex-wrap items-center gap-2">
				<div className="flex items-center gap-1">
					<Button
						variant="outline"
						size="icon-sm"
						aria-label={mode === "month" ? "Previous month" : "Previous week"}
						onClick={() => setAnchor(shiftAnchor(mode, anchor, -1))}
					>
						<HugeiconsIcon icon={ArrowLeft01Icon} />
					</Button>
					<Button variant="outline" size="sm" onClick={() => setAnchor(today)}>
						Today
					</Button>
					<Button
						variant="outline"
						size="icon-sm"
						aria-label={mode === "month" ? "Next month" : "Next week"}
						onClick={() => setAnchor(shiftAnchor(mode, anchor, 1))}
					>
						<HugeiconsIcon icon={ArrowRight01Icon} />
					</Button>
				</div>
				<h2 className="font-medium" aria-live="polite">
					{title}
				</h2>
				<div className="ms-auto flex flex-wrap items-center gap-x-3 gap-y-1">
					<ul
						aria-label="State groups"
						className="hidden items-center gap-3 text-xs text-muted-foreground md:flex"
					>
						{STATE_GROUP_ITEMS.map((group) => (
							<li key={group.value} className="flex items-center gap-1">
								<span
									aria-hidden
									className={cn(
										"h-3 w-1 rounded-full",
										GROUP_COLOR[group.value],
									)}
								/>
								{group.label}
							</li>
						))}
					</ul>
					<fieldset className="flex items-center gap-0.5">
						<legend className="sr-only">Calendar range</legend>
						{(["month", "week"] as const).map((option) => (
							<Button
								key={option}
								variant="ghost"
								size="sm"
								aria-pressed={mode === option}
								className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
								onClick={() => setMode(option)}
							>
								{option === "month" ? "Month" : "Week"}
							</Button>
						))}
					</fieldset>
				</div>
			</div>
			{undated > 0 && (
				<p className="text-xs text-muted-foreground">
					{undated === 1
						? "1 work item has no due date and isn't shown."
						: `${undated} work items have no due date and aren't shown.`}
				</p>
			)}
			<DragDropProvider
				sensors={sensors}
				plugins={plugins}
				onDragEnd={(event) => {
					const { source, target } = event.operation;
					if (event.canceled || !source || !target || !onDueDateChange) return;
					const issue = issueById.get(String(source.id));
					const day = String(target.id);
					if (issue && issue.dueDate !== day) onDueDateChange(issue.id, day);
				}}
			>
				<div className="min-w-0 rounded-lg border">
					<div
						aria-hidden
						className="grid grid-cols-7 border-b text-xs text-muted-foreground"
					>
						{weeks[0]?.map((day) => (
							<div key={day} className="truncate px-2 py-1.5">
								{weekdayName(day)}
							</div>
						))}
					</div>
					<ol
						aria-label={title}
						className="grid grid-cols-7 [&>li:nth-last-child(-n+7)]:border-b-0"
					>
						{weeks.flat().map((day) => (
							<DayCell
								key={day}
								day={day}
								mode={mode}
								inMonth={
									mode === "week" || day.slice(0, 7) === anchor.slice(0, 7)
								}
								isToday={day === today}
								items={byDay.get(day) ?? []}
								canDrag={onDueDateChange !== undefined}
								itemProps={itemProps}
							/>
						))}
					</ol>
				</div>
			</DragDropProvider>
		</div>
	);
}
