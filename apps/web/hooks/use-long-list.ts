import {
	defaultRangeExtractor,
	useVirtualizer,
	type VirtualItem,
	type Virtualizer,
} from "@tanstack/react-virtual";
import { useRef, useState } from "react";

// Shorter lists render whole: virtualising them saves little, and a rendered
// list keeps every row findable with find-in-page.
export const LONG_LIST_FROM = 100;

export type LongListPart =
	| { kind: "item"; item: VirtualItem }
	| { kind: "gap"; key: string; size: number };

// Renders only the rows near the viewport once a list is long. Rows whose ids
// `pinned` returns stay mounted wherever they are, so a focused row or a dragged
// card isn't unmounted when it moves out of view.
export function useLongList({
	ids,
	getScrollElement,
	estimateSize,
	scrollMargin,
	pinned,
	enabled = true,
}: {
	ids: readonly string[];
	getScrollElement: () => HTMLElement | null;
	estimateSize: number;
	scrollMargin?: number;
	pinned: () => (string | null | undefined)[];
	enabled?: boolean;
}): Virtualizer<HTMLElement, Element> | null {
	const on = enabled && ids.length >= LONG_LIST_FROM;
	const idsRef = useRef(ids);
	idsRef.current = ids;
	const virtualizer = useVirtualizer({
		count: ids.length,
		enabled: on,
		getScrollElement,
		estimateSize: () => estimateSize,
		getItemKey: (index) => idsRef.current[index] ?? index,
		overscan: 8,
		scrollMargin,
		rangeExtractor: (range) => {
			const shown = defaultRangeExtractor(range);
			const extra = pinned()
				.map((id) => (id ? idsRef.current.indexOf(id) : -1))
				.filter((index) => index >= 0 && !shown.includes(index));
			return extra.length ? [...shown, ...extra].sort((a, b) => a - b) : shown;
		},
	});
	return on ? virtualizer : null;
}

// The rows to render, in order, with a gap standing in for each run of rows
// left out, so the list keeps its full height.
export function longListParts(
	virtualizer: Virtualizer<HTMLElement, Element>,
): LongListPart[] {
	const margin = virtualizer.options.scrollMargin;
	const parts: LongListPart[] = [];
	let end = margin;
	for (const item of virtualizer.getVirtualItems()) {
		if (item.start > end) {
			parts.push({
				kind: "gap",
				key: `gap-${item.key}`,
				size: item.start - end,
			});
		}
		parts.push({ kind: "item", item });
		end = item.end;
	}
	const total = virtualizer.getTotalSize() + margin;
	if (total > end)
		parts.push({ kind: "gap", key: "gap-end", size: total - end });
	return parts;
}

// The id of the row that last held focus, read from its `data-row-id`. It isn't
// cleared on blur: focus may sit in a row's menu, which renders outside the row.
export function useFocusedRow() {
	const focused = useRef<string | null>(null);
	const [onFocus] = useState(() => (event: { target: EventTarget | null }) => {
		const row =
			event.target instanceof Element
				? event.target.closest<HTMLElement>("[data-row-id]")
				: null;
		if (row?.dataset.rowId) focused.current = row.dataset.rowId;
	});
	return { focusedId: () => focused.current, onFocus };
}
