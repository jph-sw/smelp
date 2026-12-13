import { defaultCollisionDetection } from "@dnd-kit/collision";
import { KeyboardSensor, PointerSensor } from "@dnd-kit/dom";
import { useSortable } from "@dnd-kit/react/sortable";
import { MoreHorizontal } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { Blocker, SubItemProgress as Progress } from "@smelp/api";
import type { IssueCard, ProjectMember, tables } from "@smelp/db";
import { Link } from "@tanstack/react-router";
import { MenuContextTrigger, type MenuController } from "@ui-sdk/react/menu";
import { itemTrailState } from "#/hooks/use-item-trail";
import type { Label } from "#/lib/data/label";
import { formatShortDay } from "#/lib/day";
import { formatPoints, formatShortPoints } from "#/lib/points";
import { cn, initials } from "#/lib/utils";
import { BlockedMarker } from "../issue/blocked-marker";
import { IssuePriorityIcon } from "../issue/issue-priority-icon";
import { IssueTypeIcon } from "../issue/issue-type-icon";
import { StateItems } from "../issue/item-field-items";
import { SubItemProgress } from "../issue/sub-item-progress";
import { LabelChips } from "../label/label-chips";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { Button } from "../ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";

// A card that overlaps the pointer's column only at its edge would outrank that
// column, which has a lower priority so cards inside it win. Cards in other columns
// stay out of it, so a drop into another column's empty space lands there.
const inPointerColumn: typeof defaultCollisionDetection = (input) => {
	const pointer = input.dragOperation.position.current;
	const bounds = input.droppable.shape?.boundingRectangle;
	if (
		pointer &&
		bounds &&
		(pointer.x < bounds.left || pointer.x > bounds.right)
	) {
		return null;
	}
	return defaultCollisionDetection(input);
};

// The card is a link, so Enter opens it, as it does in the list. Space still
// picks it up to move with the arrow keys.
const sensors = [
	PointerSensor,
	KeyboardSensor.configure({
		keyboardCodes: {
			...KeyboardSensor.defaults.keyboardCodes,
			start: ["Space"],
		},
	}),
];

export function IssueItem({
	issue,
	column,
	index,
	workspaceId,
	assignee,
	labels = [],
	blockedBy,
	subItems,
	draggable = true,
	overdue = false,
	states,
	onMove,
	moveMenu,
	contextMenu,
	trail,
}: {
	issue: IssueCard;
	/** The state whose column shows it, which differs from its own while dragged. */
	column: string;
	/** Its place in that column, top first. */
	index: number;
	workspaceId: string;
	assignee?: ProjectMember;
	labels?: Label[];
	/** The open items blocking it, which a marker names. */
	blockedBy?: readonly Blocker[];
	/** How many of its sub-items are done, if it has any. */
	subItems?: Progress | null;
	draggable?: boolean;
	overdue?: boolean;
	/**
	 * With onMove, a menu changes the state without dragging. Touch screens always show
	 * it; elsewhere it shows while focused, so keyboard users can move cards too.
	 */
	states?: tables["state"][];
	onMove?: (stateId: string) => void;
	/** Opens the move menu from outside, as S does. */
	moveMenu?: MenuController;
	/** The board's item context menu, which right-click and Shift+F10 open for this card. */
	contextMenu?: MenuController<string>;
	/** Every card on the board in order, which J and K on the opened item step through. */
	trail?: readonly string[];
}) {
	const { ref, isDragging } = useSortable({
		id: issue.id,
		index,
		group: column,
		type: "issue",
		accept: "issue",
		collisionDetector: inPointerColumn,
		sensors,
		disabled: !draggable,
	});
	const canMove = Boolean(draggable && states && onMove);

	return (
		<MenuContextTrigger
			controller={contextMenu}
			payload={issue.id}
			disabled={!contextMenu}
			render={
				<div
					className="relative"
					data-card-id={issue.id}
					data-card-state={issue.state}
				/>
			}
		>
			<Link
				to="/$id/browse/$issueId"
				params={{ id: workspaceId, issueId: issue.id }}
				state={trail && itemTrailState(trail)}
				id={issue.id}
				ref={ref}
				className="block w-full rounded-md border bg-card p-2.5 shadow-raised outline-none transition-colors duration-150 hover:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]"
			>
				<div className="mb-1 flex items-center justify-between gap-2">
					<span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
						<IssueTypeIcon type={issue.type} projectId={issue.projectId} />
						{issue.id}
					</span>
					<span
						className={cn(
							"flex items-center gap-1.5",
							canMove && "pointer-coarse:me-9",
						)}
					>
						{issue.estimate !== null && (
							<span
								title={formatPoints(issue.estimate)}
								className="rounded-full bg-muted px-1.5 text-xs font-medium text-muted-foreground tabular-nums"
							>
								{formatShortPoints(issue.estimate)}
							</span>
						)}
						{issue.priority !== "none" && (
							<IssuePriorityIcon priority={issue.priority} />
						)}
						{assignee && (
							<Avatar
								size="sm"
								title={`Assigned to ${assignee.displayName}`}
								label={`Assigned to ${assignee.displayName}`}
							>
								<AvatarImage src={assignee.image ?? undefined} alt="" />
								<AvatarFallback>
									{initials(assignee.displayName)}
								</AvatarFallback>
							</Avatar>
						)}
					</span>
				</div>
				<div className="text-sm [overflow-wrap:anywhere]">{issue.title}</div>
				<LabelChips labels={labels} className="mt-1.5" />
				<BlockedMarker
					blockers={blockedBy}
					className="mt-1.5 flex w-fit max-w-full"
				/>
				<SubItemProgress progress={subItems} className="mt-1.5 flex w-fit" />
				{issue.dueDate && (
					<div
						className={cn(
							"mt-1.5 text-xs text-muted-foreground",
							overdue && "font-medium text-destructive",
						)}
					>
						Due {formatShortDay(issue.dueDate)}
						{overdue && " · Overdue"}
					</div>
				)}
			</Link>
			{canMove && states && onMove && (
				<DropdownMenu controller={moveMenu}>
					<DropdownMenuTrigger
						render={
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={`Move ${issue.id} to another state`}
								className={cn(
									"pointer-events-none absolute top-0 right-0 bg-card opacity-0 focus-visible:pointer-events-auto focus-visible:opacity-100 data-open:pointer-events-auto data-open:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
									isDragging && "invisible",
								)}
							/>
						}
					>
						<HugeiconsIcon icon={MoreHorizontal} className="size-4" />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="min-w-48">
						<DropdownMenuGroup>
							<DropdownMenuLabel>Move to</DropdownMenuLabel>
							<StateItems
								value={issue.state}
								states={states}
								item={issue}
								onChange={onMove}
							/>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</MenuContextTrigger>
	);
}
