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
import { MinusSignIcon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { IssueCard } from "@smelp/db";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { planCycle } from "#/lib/cycle-plan";
import { cyclesQueryOptions } from "#/lib/data/cycle";
import {
	invalidateItemPages,
	invalidateProjectRollups,
	issuesQueryOptions,
	updateIssue,
} from "#/lib/data/issue";
import { statesQueryOptions } from "#/lib/data/state";
import { toastError } from "#/lib/errors";
import { formatPoints, formatShortPoints } from "#/lib/points";
import { IssuePriorityIcon } from "../issue/issue-priority-icon";
import { IssueTypeIcon } from "../issue/issue-type-icon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { averageVelocity, measuredCycles } from "./cycle-parts";

type Move = { id: string; cycleId: string | null };
type Side = "backlog" | "planned";
type Selection = {
	selected: Set<string>;
	onSelect: (id: string, selected: boolean) => void;
};

const sensors = [
	PointerSensor.configure({
		// The title link fills most of the row, so it has to be a grip too. Mouse drags
		// start on distance alone, so a slow click on the title still navigates.
		preventActivation: (event) =>
			event.target instanceof Element &&
			event.target.closest("button, input") !== null,
		activationConstraints: (event) =>
			event.pointerType === "touch"
				? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
				: [new PointerActivationConstraints.Distance({ value: 5 })],
	}),
];

// dnd-kit's defaults minus Accessibility, which would make each row a focusable
// button when the + and − buttons are already the keyboard path. A dropped row
// remounts in the other pane, so the drop animation would play on a stale node.
const plugins = [
	AutoScroller,
	Cursor,
	Feedback.configure({ dropAnimation: null }),
	PreventSelection,
];

function PlanRow({
	issue,
	side,
	workspaceId,
	buttonRefs,
	selection,
	onMove,
}: {
	issue: IssueCard;
	side: Side;
	workspaceId: string;
	buttonRefs: Map<string, HTMLButtonElement>;
	selection?: Selection;
	onMove: (issue: IssueCard, side: Side) => void;
}) {
	const adding = side === "backlog";
	const { ref, isDragging } = useDraggable({
		id: issue.id,
		type: "plan-item",
		data: { side },
	});
	return (
		<li
			ref={ref}
			data-dragging={isDragging || undefined}
			className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 hover:bg-muted data-dragging:bg-card data-dragging:opacity-60 pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]"
		>
			{selection && (
				<Checkbox
					aria-label={`Select ${issue.id}`}
					checked={selection.selected.has(issue.id)}
					onCheckedChange={(checked) =>
						selection.onSelect(issue.id, checked === true)
					}
				/>
			)}
			<IssueTypeIcon type={issue.type} projectId={issue.projectId} />
			<span className="w-16 shrink-0 truncate text-xs font-semibold text-foreground/70">
				{issue.id}
			</span>
			<Link
				to="/$id/browse/$issueId"
				params={{ id: workspaceId, issueId: issue.id }}
				className="min-w-0 flex-1 truncate text-sm hover:underline"
			>
				{issue.title}
			</Link>
			{issue.priority === "none" ? (
				<span className="size-4 shrink-0" />
			) : (
				<IssuePriorityIcon priority={issue.priority} />
			)}
			<span className="w-10 shrink-0 text-end text-xs text-muted-foreground">
				{issue.estimate == null ? "–" : formatShortPoints(issue.estimate)}
			</span>
			<Button
				ref={(button) => {
					if (button) buttonRefs.set(issue.id, button);
					else buttonRefs.delete(issue.id);
				}}
				variant="ghost"
				size="icon-sm"
				aria-label={
					adding ? `Add ${issue.id} to cycle` : `Remove ${issue.id} from cycle`
				}
				title={adding ? "Add to cycle" : "Remove from cycle"}
				onClick={() => onMove(issue, side)}
			>
				<HugeiconsIcon
					icon={adding ? PlusSignIcon : MinusSignIcon}
					aria-hidden
				/>
			</Button>
		</li>
	);
}

function PlanPane({
	title,
	summary,
	action,
	issues,
	side,
	emptyText,
	workspaceId,
	buttonRefs,
	selection,
	onMove,
}: {
	title: string;
	summary?: string;
	action?: ReactNode;
	issues: IssueCard[];
	side: Side;
	emptyText: string;
	workspaceId: string;
	buttonRefs: Map<string, HTMLButtonElement>;
	selection?: Selection;
	onMove: (issue: IssueCard, side: Side) => void;
}) {
	const { ref, isDropTarget } = useDroppable({
		id: side,
		accept: (source) =>
			source.type === "plan-item" && source.data.side !== side,
	});
	return (
		<section
			ref={ref}
			data-drop-target={isDropTarget || undefined}
			className="flex max-h-full min-h-0 flex-col rounded-lg border transition-colors duration-150 data-drop-target:border-ring data-drop-target:bg-foreground/5"
		>
			<header className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b px-3 py-2">
				<h2 className="text-sm font-medium">{title}</h2>
				<span className="text-xs text-muted-foreground">{issues.length}</span>
				{summary !== undefined && (
					<p
						aria-live="polite"
						className="ms-auto text-xs text-muted-foreground"
					>
						{summary}
					</p>
				)}
				{action}
			</header>
			{issues.length === 0 ? (
				<p className="p-3 text-sm text-muted-foreground">{emptyText}</p>
			) : (
				<ul aria-label={title} className="min-h-0 overflow-y-auto p-1">
					{issues.map((issue) => (
						<PlanRow
							key={issue.id}
							issue={issue}
							side={side}
							workspaceId={workspaceId}
							buttonRefs={buttonRefs}
							selection={selection}
							onMove={onMove}
						/>
					))}
				</ul>
			)}
		</section>
	);
}

export function CyclePlanner({
	workspaceId,
	projectId,
	cycleId,
}: {
	workspaceId: string;
	projectId: string;
	cycleId: string;
}) {
	const queryClient = useQueryClient();
	const issuesQuery = issuesQueryOptions({ projectId });
	const { data: issues } = useSuspenseQuery(issuesQuery);
	const { data: states } = useSuspenseQuery(statesQueryOptions({ projectId }));
	const { data: cycles } = useSuspenseQuery(cyclesQueryOptions({ projectId }));
	const plan = planCycle(issues, states, cycleId);
	const velocity = averageVelocity(measuredCycles(cycles));

	const buttonRefs = useRef(new Map<string, HTMLButtonElement>()).current;
	const [focusNext, setFocusNext] = useState<{ id: string }>();
	useEffect(() => {
		if (focusNext) buttonRefs.get(focusNext.id)?.focus();
	}, [focusNext, buttonRefs]);

	const setCycleId = ({ id, cycleId }: Move) =>
		queryClient.setQueryData(issuesQuery.queryKey, (current) =>
			current?.map((issue) =>
				issue.id === id ? { ...issue, cycleId } : issue,
			),
		);

	const [selected, setSelected] = useState(() => new Set<string>());

	const mutationKey = ["plan-cycle", cycleId];
	const inFlight = useRef(0);
	const { mutate: move } = useMutation({
		mutationKey,
		mutationFn: updateIssue,
		onMutate: async (change: Move) => {
			inFlight.current += 1;
			setSelected((current) => {
				const next = new Set(current);
				next.delete(change.id);
				return next;
			});
			await queryClient.cancelQueries({ queryKey: issuesQuery.queryKey });
			const previous = issues.find((issue) => issue.id === change.id);
			setCycleId(change);
			return { id: change.id, cycleId: previous?.cycleId ?? null };
		},
		onError: (error, _change, rollback) => {
			if (rollback) setCycleId(rollback);
			toastError(error, "Couldn't move the work item.");
		},
		onSettled: (_saved, _error, { id }) => {
			const settled = invalidateItemPages(queryClient, id);
			// A refetch while a later move is in flight would undo that move on
			// screen, and adding a selection moves many items at once, so only the
			// last one to settle refreshes the list and the cycle totals. Moves that
			// answer together are all still pending in each other's onSettled, so
			// this counts them itself.
			inFlight.current -= 1;
			if (inFlight.current > 0) return settled;
			return Promise.all([
				settled,
				invalidateProjectRollups(queryClient, projectId),
				queryClient.invalidateQueries({ queryKey: issuesQuery.queryKey }),
			]);
		},
	});

	const onMove = (issue: IssueCard, side: Side) => {
		// The row leaves its list, so keyboard focus goes to its neighbour's button.
		const list = plan[side];
		const index = list.findIndex((other) => other.id === issue.id);
		const neighbour = list[index + 1] ?? list[index - 1];
		setFocusNext(neighbour && { id: neighbour.id });
		move({ id: issue.id, cycleId: side === "backlog" ? cycleId : null });
	};

	const chosen = plan.backlog.filter((issue) => selected.has(issue.id));
	const selection: Selection = {
		selected,
		onSelect: (id, on) =>
			setSelected((current) => {
				const next = new Set(current);
				if (on) next.add(id);
				else next.delete(id);
				return next;
			}),
	};

	const addChosen = () => {
		// The button goes away with the selection, so focus goes to a row left behind.
		const first = plan.backlog.findIndex((issue) => selected.has(issue.id));
		const remaining =
			plan.backlog.slice(first).find((issue) => !selected.has(issue.id)) ??
			plan.backlog[first - 1];
		setFocusNext(remaining && { id: remaining.id });
		for (const issue of chosen) move({ id: issue.id, cycleId });
	};

	const summary = [
		formatPoints(plan.points),
		plan.unestimated > 0 && `${plan.unestimated} unestimated`,
		velocity && `velocity ${formatPoints(velocity.points)}`,
		velocity && plan.points > velocity.points && "over velocity",
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<DragDropProvider
			sensors={sensors}
			plugins={plugins}
			onDragEnd={(event) => {
				const { source, target } = event.operation;
				if (event.canceled || !source || !target) return;
				move({
					id: String(source.id),
					cycleId: target.id === "planned" ? cycleId : null,
				});
			}}
		>
			<div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 md:grid-cols-2 md:grid-rows-[minmax(0,1fr)] md:items-start">
				<PlanPane
					title="Backlog"
					action={
						chosen.length > 0 && (
							<Button
								variant="outline"
								size="xs"
								className="-my-1 ms-auto self-center"
								onClick={addChosen}
							>
								Add {chosen.length} to cycle
							</Button>
						)
					}
					issues={plan.backlog}
					side="backlog"
					emptyText="Every open work item is already in a cycle."
					workspaceId={workspaceId}
					buttonRefs={buttonRefs}
					selection={selection}
					onMove={onMove}
				/>
				<PlanPane
					title="In this cycle"
					summary={summary}
					issues={plan.planned}
					side="planned"
					emptyText="Nothing planned yet. Add work items from the backlog."
					workspaceId={workspaceId}
					buttonRefs={buttonRefs}
					onMove={onMove}
				/>
			</div>
		</DragDropProvider>
	);
}
