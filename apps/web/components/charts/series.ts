/** How many categorical colours there are before the rest fold into "Other". */
export const SERIES_COUNT = 7;

/** Slot n's colour (from 0), from the --series-* tokens in styles.css. */
export const seriesColor = (n: number) =>
	n < SERIES_COUNT ? `var(--series-${n + 1})` : "var(--series-other)";

export const OTHER_COLOR = "var(--series-other)";

/**
 * The first `keep` items as they are and the rest summed into one "other"
 * item, so a chart never runs out of distinguishable colours.
 */
export function foldRest<T extends { count: number }>(
	items: T[],
	keep: number,
): { kept: T[]; other: number; otherItems: number } {
	if (items.length <= keep + 1) return { kept: items, other: 0, otherItems: 0 };
	const rest = items.slice(keep);
	return {
		kept: items.slice(0, keep),
		other: rest.reduce((sum, item) => sum + item.count, 0),
		otherItems: rest.length,
	};
}
