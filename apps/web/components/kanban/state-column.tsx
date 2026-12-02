import { useDragDropMonitor, useDroppable } from "@dnd-kit/react";
import {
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

export function StateColumn({
	state,
	collapsed = false,
	onToggleCollapsed,
	onCreate,
	cardIds = [],
	renderCard,
}: {
	state: tables["state"];
	/** The cards' ids, top first. */
	cardIds?: string[];
	renderCard?: (id: string, index: number) => ReactNode;
	collapsed?: boolean;
	onToggleCollapsed?: () => void;
	onCreate?: () => void;
}) {
	const [isHovered, setIsHovered] = useState(false);

	const { ref } = useDroppable({
		id: state.id,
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
			if (state.id === event.operation.target?.id) {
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
		pinned: () => [dragging.current, focus.focusedId()],
		enabled: !collapsed && Boolean(renderCard),
	});

	return (
		<div
			className={cn(
				"group relative flex h-full min-h-0 shrink-0 flex-col pointer-coarse:snap-start",
				collapsed
					? "w-10 items-center gap-2 overflow-hidden rounded-lg py-1 text-sm transition-colors duration-150"
					: "w-[min(18rem,calc(100vw-3.5rem))] sm:w-87.5",
				collapsed && isHovered && "bg-foreground/5",
			)}
			style={{ "--state-color": state.color } as React.CSSProperties}
			ref={collapsed ? ref : undefined}
			id={collapsed ? state.id : undefined}
		>
			{!collapsed && onCreate && (
				<Button
					variant="ghost"
					size="icon-sm"
					className={cn(
						"absolute top-1.5 z-3 shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
						onToggleCollapsed ? "end-8" : "end-0",
					)}
					// Not "New work item": name matching would also hit the sidebar button.
					aria-label={`Add work item to ${state.name}`}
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
					<div className="shrink-0 font-medium text-muted-foreground tabular-nums">
						{count}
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
								<div className="shrink-0 ps-2 font-medium text-muted-foreground tabular-nums">
									{count}
								</div>
							</div>
						</div>
					</div>
					<div
						className={cn(
							"state-well min-h-30 flex-1 overflow-y-auto rounded-xl bg-well p-1.5 transition-colors duration-150",
							isHovered && "bg-foreground/5",
						)}
						ref={wellRef}
						id={state.id}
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
