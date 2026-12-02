// inspiration took from https://github.com/R4ULtv/ui/blob/master/registry/icon-picker/icon-picker-tanstack.tsx
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { createParts } from "@ui-sdk/react/primitive";
import * as React from "react";
import { Input } from "#/components/ui/input";
import { useDebounce } from "#/hooks/use-debounce";
import { useIconCollection } from "#/lib/icon-collection";
import { iconGrid } from "#/lib/icon-grid";
import { cn } from "#/lib/utils";

const Grid = createParts(iconGrid, { root: "div", row: "div", cell: "button" });

// Touch screens get fewer, bigger cells, so each icon is a 44px target.
const coarseQuery = "(pointer: coarse)";
function subscribeCoarse(onChange: () => void) {
	const mql = window.matchMedia(coarseQuery);
	mql.addEventListener("change", onChange);
	return () => mql.removeEventListener("change", onChange);
}
function useCoarsePointer() {
	return React.useSyncExternalStore(
		subscribeCoarse,
		() => window.matchMedia(coarseQuery).matches,
		() => false,
	);
}

const IconItem = React.memo(
	({
		iconName,
		icon,
		gridId,
		row,
		col,
		setSelectedIcon,
		selectedIcon,
	}: {
		iconName: string;
		icon: IconSvgElement | undefined;
		gridId: string;
		row: number;
		col: number;
		setSelectedIcon?: (iconName: string) => void;
		selectedIcon?: string | null;
	}) => {
		const handleClick = React.useCallback(() => {
			setSelectedIcon?.(iconName);
		}, [iconName, setSelectedIcon]);
		return (
			<Grid.Cell
				id={`${gridId}-${row}-${col}`}
				row={row}
				col={col}
				data-compact
				className={cn(
					"flex items-center justify-center size-full rounded-md cursor-pointer text-popover-foreground/70 hover:bg-muted hover:text-popover-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
					selectedIcon === iconName &&
						"bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground",
				)}
				onClick={handleClick}
				title={iconName}
				type="button"
				aria-label={`Select ${iconName} icon`}
				aria-selected={selectedIcon === iconName}
			>
				<HugeiconsIcon icon={icon as never} size={24} />
			</Grid.Cell>
		);
	},
);
IconItem.displayName = "IconItem";

const IconPicker = React.memo(
	({
		setSelectedIcon,
		selectedIcon,
		className,
		...props
	}: {
		setSelectedIcon?: (iconName: string) => void;
		selectedIcon?: string | null;
	} & React.ComponentProps<"div">) => {
		const [searchQuery, setSearchQuery] = React.useState("");
		const debouncedSearchQuery = useDebounce(searchQuery, 200);

		const allIcons = useIconCollection();

		const iconsMap = React.useMemo(
			() =>
				Object.keys(allIcons ?? {}).filter(
					(key) => key.endsWith("Icon") && Array.isArray(allIcons?.[key]),
				),
			[allIcons],
		);

		const filteredIcons = React.useMemo(() => {
			if (!debouncedSearchQuery.trim()) return iconsMap;
			return iconsMap.filter((iconName) =>
				iconName.toLowerCase().includes(debouncedSearchQuery.toLowerCase()),
			);
		}, [iconsMap, debouncedSearchQuery]);

		const handleSearchChange = React.useCallback(
			(e: React.ChangeEvent<HTMLInputElement>) => {
				setSearchQuery(e.target.value);
			},
			[],
		);

		const parentRef = React.useRef<HTMLDivElement>(null);
		const gridId = React.useId();
		const coarse = useCoarsePointer();
		const ITEMS_PER_ROW = coarse ? 6 : 9;
		const ROW_SIZE = coarse ? 44 : 28;
		const totalRows = Math.ceil(filteredIcons.length / ITEMS_PER_ROW);

		const rowVirtualizerForGrid = useVirtualizer({
			count: totalRows,
			getScrollElement: () => parentRef.current,
			estimateSize: () => ROW_SIZE,
			overscan: 10,
		});
		// The virtualizer keeps its measured rows, so a new row size needs a re-measure.
		// biome-ignore lint/correctness/useExhaustiveDependencies: ROW_SIZE is the trigger.
		React.useEffect(() => {
			rowVirtualizerForGrid.measure();
		}, [ROW_SIZE, rowVirtualizerForGrid]);

		return (
			<div
				className={cn(
					"max-w-72 pointer-coarse:w-72 bg-popover rounded-lg border shadow-md",
					className,
				)}
				{...props}
			>
				<div className="relative mt-1.5 mx-1.5">
					<Input
						autoComplete="off"
						autoCorrect="off"
						autoCapitalize="off"
						spellCheck={false}
						className="border-none focus-visible:ring-2 font-semibold px-2.5 py-2 min-w-0 md:min-w-[252px]"
						placeholder="Search..."
						type="text"
						value={searchQuery}
						onChange={handleSearchChange}
						aria-label="Search icons"
					/>
				</div>
				<div className="relative h-80 p-1.5">
					{!allIcons && (
						<p className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
							Loading icons...
						</p>
					)}
					<div ref={parentRef} className="overflow-auto h-full w-full">
						<Grid.Root
							count={filteredIcons.length}
							cols={ITEMS_PER_ROW}
							pageSize={Math.floor(320 / ROW_SIZE)}
							onReveal={(row) => rowVirtualizerForGrid.scrollToIndex(row)}
							aria-label="Icons"
							aria-rowcount={totalRows}
							aria-colcount={ITEMS_PER_ROW}
							className="relative w-full"
							style={{ height: `${rowVirtualizerForGrid.getTotalSize()}px` }}
						>
							{rowVirtualizerForGrid
								.getVirtualItems()
								.map(
									(virtualRow: {
										index: number;
										size: number;
										start: number;
									}) => {
										const rowStartIndex = virtualRow.index * ITEMS_PER_ROW;
										const rowIcons = filteredIcons.slice(
											rowStartIndex,
											rowStartIndex + ITEMS_PER_ROW,
										);

										return (
											<Grid.Row
												key={virtualRow.index}
												aria-rowindex={virtualRow.index + 1}
												className={cn(
													"grid absolute top-0 left-0 w-full",
													coarse ? "grid-cols-6" : "grid-cols-9",
												)}
												style={{
													height: `${virtualRow.size}px`,
													transform: `translateY(${virtualRow.start}px)`,
												}}
											>
												{rowIcons.map((iconName, col) => (
													<IconItem
														key={iconName}
														iconName={iconName}
														gridId={gridId}
														row={virtualRow.index}
														col={col}
														icon={allIcons?.[iconName]}
														setSelectedIcon={setSelectedIcon}
														selectedIcon={selectedIcon}
													/>
												))}
											</Grid.Row>
										);
									},
								)}
						</Grid.Root>
					</div>
				</div>
			</div>
		);
	},
);
IconPicker.displayName = "IconPicker";
export default IconPicker;
