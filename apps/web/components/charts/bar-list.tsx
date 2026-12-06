import type { ReactNode } from "react";
import { cn } from "#/lib/utils";

/** The classes a wrapped BarList row needs to keep its columns. */
export const BAR_LIST_ROW =
	"grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-sm";

export type BarListRow = {
	key: string;
	label: ReactNode;
	value: number;
	/** The number as read beside the bar, like "3 items · 5 pts". */
	detail: ReactNode;
	/** A greyed label, for a "nobody" or "other" row. */
	muted?: boolean;
};

/**
 * Horizontal bars, one per row, each named in text and scaled to the largest.
 * `wrap` can turn a row into a link or button.
 */
export function BarList({
	rows,
	wrap,
	className,
}: {
	rows: BarListRow[];
	wrap?: (row: BarListRow, content: ReactNode) => ReactNode;
	className?: string;
}) {
	const max = Math.max(1, ...rows.map((row) => row.value));
	return (
		<ul className={cn("flex flex-col gap-2", className)}>
			{rows.map((row) => {
				const content = (
					<>
						<span
							className={
								row.muted ? "truncate text-muted-foreground" : "truncate"
							}
						>
							{row.label}
						</span>
						<span aria-hidden className="h-2 rounded-sm bg-muted">
							<span
								className="block h-full rounded-sm bg-primary"
								style={{ width: `${(row.value / max) * 100}%` }}
							/>
						</span>
						<span className="text-xs text-muted-foreground tabular-nums">
							{row.detail}
						</span>
					</>
				);
				return (
					<li key={row.key} className={wrap ? undefined : BAR_LIST_ROW}>
						{wrap ? wrap(row, content) : content}
					</li>
				);
			})}
		</ul>
	);
}
