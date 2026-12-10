import { useDragDropMonitor, useDroppable } from "@dnd-kit/react";
import {
	Alert02Icon,
	ArrowLeftDoubleIcon,
	ArrowRightDoubleIcon,
	PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { tables } from "@smelp/db";
import {
	Fragment,
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { Button } from "#/components/ui/button";
import {
	longListParts,
	useFocusedRow,
	useLongList,
} from "#/hooks/use-long-list";
import { cn } from "#/lib/utils";
import { StateDot } from "../issue/state-dot";

/** The cards' story points added up, or null when none has an estimate. */
export function sumPoints(
	ids: string[],
	estimateOf: (id: string) => number | null | undefined,
): number | null {
	let total: number | null = null;
	for (const id of ids) {
		const estimate = estimateOf(id);
		if (estimate != null) total = (total ?? 0) + estimate;
	}
	// Half points add up to float noise, like 0.1 + 0.2.
	return total === null ? null : Math.round(total * 100) / 100;
}

export function StateColumn({
	state,
	dropId = state.id,
	inLane = false,
	collapsed = false,
	onToggleCollapsed,
	onCreate,
	createBlocked = null,
	cardIds = [],
	points = null,
	renderCard,
	pinnedCardId = null,
	refusesDrop = null,
}: {
	state: tables["state"];
	/** Its id as a drop target, which differs from the state's in a swimlane. */
	dropId?: string;
	/** In a swimlane the column grows with its cards, up to a limit, instead of filling the board's height. */
	inLane?: boolean;
	/** The cards' ids, top first. */
	cardIds?: string[];
	/** The cards' story points added up, or null when none has an estimate. */
	points?: number | null;
	renderCard?: (id: string, index: number) => ReactNode;
	/** A card to render wherever it is in a long column, such as the one a shortcut is moving focus to. */
	pinnedCardId?: string | null;
	/**
	 * Why this column won't take the card being dragged, like "Can't move here"
	 * (the project's allowed moves) or "Admins only" (who may move into the
	 * state), or null when it will.
	 */
	refusesDrop?: string | null;
	collapsed?: boolean;
	onToggleCollapsed?: () => void;
	onCreate?: () => void;
	/** Why the person can't create a work item in this state, or null when they can. */
	createBlocked?: { hint: string; reason: string } | null;
}) {
	const [isHovered, setIsHovered] = useState(false);

	const { ref } = useDroppable({
		id: dropId,
		type: "column",
		accept: "issue",
		// Low, so a card under the pointer wins over the column around it.
		collisionPriority: 1,
	});

	const dragging = useRef<string | null>(null);
	useDragDropMonitor({
		onDragStart(event) {
			const id = event.operation.source?.id;
			dragging.current = id == null ? null : String(id);
		},
		onDragOver(event) {
			if (dropId === event.operation.target?.id) {
				setIsHovered(true);
			} else {
				setIsHovered(false);
			}
		},
		onDragEnd() {
			dragging.current = null;
			setIsHovered(false);
		},
	});

	const dot = (
		<div className="flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-xs">
			<StateDot color={state.color} />
		</div>
	);
	const count = cardIds.length;
	const limit = state.wipLimit ?? null;
	const overLimit = limit !== null && count > limit;
	const countText = limit === null ? `${count}` : `${count} / ${limit}`;
	const countTitle =
		limit === null
			? undefined
			: overLimit
				? `${count} work items, over the WIP limit of ${limit}`
				: `${count} work items, WIP limit ${limit}`;

	const [well, setWell] = useState<HTMLDivElement | null>(null);
	const wellRef = useCallback(
		(element: HTMLDivElement | null) => {
			ref(element);
			setWell(element);
		},
		[ref],
	);
	const focus = useFocusedRow();
	useEffect(() => {
		if (!well) return;
		well.addEventListener("focusin", focus.onFocus);
		return () => well.removeEventListener("focusin", focus.onFocus);
	}, [well, focus.onFocus]);
	// A long column renders the cards near its viewport. The dragged card stays
	// mounted, or the drag would lose its source when it scrolled out of view.
	const virtualizer = useLongList({
		ids: cardIds,
		getScrollElement: () => well,
		estimateSize: 76,
		pinned: () => [dragging.current, focus.focusedId(), pinnedCardId],
		enabled: !collapsed && Boolean(renderCard),
	});

	return (
		<div
			data-refuses-drop={refusesDrop || undefined}
			title={refusesDrop ? `${refusesDrop}: ${state.name}` : undefined}
			className={cn(
				"group relative flex min-h-0 shrink-0 flex-col pointer-coarse:snap-start",
				!inLane && "h-full",
				collapsed
					? "w-10 items-center gap-2 overflow-hidden rounded-lg py-1 text-sm transition-colors duration-150"
					: "w-[min(18rem,calc(100vw-3.5rem))] sm:w-87.5",
				collapsed && isHovered && !refusesDrop && "bg-foreground/5",
				refusesDrop && "cursor-not-allowed opacity-50",
			)}
			style={{ "--state-color": state.color } as React.CSSProperties}
			ref={collapsed ? ref : undefined}
			id={collapsed ? dropId : undefined}
		>
			{!collapsed && onCreate && (
				<Button
					variant="ghost"
					size="icon-sm"
					className={cn(
						"absolute top-1.5 z-3 shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
						// Shown dimmed, as a disabled button is.
						createBlocked &&
							"group-hover:opacity-50 focus-visible:opacity-50 pointer-coarse:opacity-50",
						onToggleCollapsed ? "end-8" : "end-0",
					)}
					// Not "New work item": name matching would also hit the sidebar button.
					aria-label={`Add work item to ${state.name}`}
					// Still focusable, so its title can say who may.
					disabled={createBlocked !== null}
					focusableWhenDisabled
					title={
						createBlocked
							? `${createBlocked.hint}: ${createBlocked.reason}`
							: undefined
					}
					onClick={onCreate}
				>
					<HugeiconsIcon icon={PlusSignIcon} />
				</Button>
			)}
			{/* One button in both layouts, so keyboard focus survives the toggle. */}
			{onToggleCollapsed && (
				<Button
					variant="ghost"
					size="icon-sm"
					className={cn(
						"shrink-0",
						!collapsed &&
							"absolute end-0 top-1.5 z-3 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
					)}
					aria-expanded={!collapsed}
					aria-label={`${collapsed ? "Expand" : "Collapse"} ${state.name}`}
					onClick={onToggleCollapsed}
				>
					<HugeiconsIcon
						icon={collapsed ? ArrowRightDoubleIcon : ArrowLeftDoubleIcon}
					/>
				</Button>
			)}
			{collapsed ? (
				<>
					{dot}
					<div
						className="min-h-0 truncate font-medium [writing-mode:vertical-rl]"
						title={state.name}
					>
						{state.name}
					</div>
					<div
						className={cn(
							"shrink-0 font-medium text-muted-foreground tabular-nums",
							limit !== null && "text-xs",
							overLimit && "text-destructive",
						)}
						title={countTitle}
					>
						{/* Without spaces, so it fits the narrow column. */}
						{limit === null ? count : `${count}/${limit}`}
						{overLimit && <span className="sr-only">, over the WIP limit</span>}
					</div>
				</>
			) : (
				<>
					<div className="sticky top-0 z-2 w-full shrink-0 py-1">
						<div
							className={cn(
								"relative flex w-full shrink-0 items-center gap-1 py-1.5 text-sm",
								onCreate && onToggleCollapsed
									? "pe-16"
									: (onCreate || onToggleCollapsed) && "pe-8",
							)}
						>
							{dot}
							<div className="relative flex w-full items-baseline overflow-hidden">
								<div className="truncate overflow-hidden font-medium">
									{state.name}
								</div>
								<div
									className={cn(
										"flex shrink-0 items-center gap-1 self-center ps-2 font-medium text-muted-foreground tabular-nums",
										overLimit && "text-destructive",
									)}
									title={countTitle}
								>
									{overLimit && (
										<HugeiconsIcon
											icon={Alert02Icon}
											className="size-3.5"
											aria-hidden
										/>
									)}
									{countText}
									{overLimit && (
										<span className="sr-only">, over the WIP limit</span>
									)}
								</div>
								{refusesDrop && (
									<div className="shrink-0 self-center ps-2 text-xs text-muted-foreground">
										{refusesDrop}
									</div>
								)}
								{points !== null && (
									<div
										className="shrink-0 self-center ps-2 text-muted-foreground tabular-nums"
										title={`${points} story points`}
									>
										{points} pts
									</div>
								)}
							</div>
						</div>
					</div>
					<div
						className={cn(
							"state-well min-h-30 overflow-y-auto rounded-xl bg-well p-1.5 transition-colors duration-150",
							inLane ? "max-h-[min(32rem,60vh)]" : "flex-1",
							isHovered && !refusesDrop && "bg-foreground/5",
							refusesDrop &&
								"bg-transparent outline-2 outline-dashed -outline-offset-2 outline-border",
						)}
						ref={wellRef}
						id={dropId}
					>
						{virtualizer && renderCard ? (
							<div className="relative">
								{longListParts(virtualizer).map((part) => {
									if (part.kind === "gap") {
										return (
											<div
												key={part.key}
												aria-hidden
												style={{ height: part.size }}
											/>
										);
									}
									const id = cardIds[part.item.index];
									return (
										<div
											key={id}
											ref={virtualizer.measureElement}
											data-index={part.item.index}
											data-row-id={id}
											className="pb-2"
										>
											{renderCard(id, part.item.index)}
										</div>
									);
								})}
							</div>
						) : (
							<div className="relative space-y-2">
								{/* Keyed by id, so a card that leaves takes its state (an open menu) with it. */}
								{renderCard &&
									cardIds.map((id, index) => (
										<Fragment key={id}>{renderCard(id, index)}</Fragment>
									))}
							</div>
						)}
					</div>
				</>
			)}
		</div>
	);
}
