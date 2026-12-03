import { useShortcut } from "@ui-sdk/react/shortcuts";

// J and K move focus through the items in `ids`, top first, and stop at the
// ends. With nothing focused they start at the first item. Enter opens the
// focused item's link, and S, with `onState`, opens the focused item's state.
export function useItemShortcuts({
	enabled = true,
	ids,
	focusedId,
	lastFocusedId,
	focus,
	isOnLink,
	onState,
}: {
	enabled?: boolean;
	ids: readonly string[];
	/** The item that has focus now. */
	focusedId: () => string | null;
	/** The item that last had focus, which J and K go on from. */
	lastFocusedId: () => string | null;
	focus: (id: string) => void;
	/** Whether focus is on an item's own link, which Enter follows. */
	isOnLink: () => boolean;
	onState?: (id: string) => void;
}) {
	const step = (by: number) => {
		if (ids.length === 0) return;
		const at = ids.indexOf(focusedId() ?? lastFocusedId() ?? "");
		const next = at === -1 ? 0 : Math.min(Math.max(at + by, 0), ids.length - 1);
		focus(ids[next]);
	};
	useShortcut(enabled ? "j" : null, () => step(1), {
		description: "Focus the next item",
	});
	useShortcut(enabled ? "k" : null, () => step(-1), {
		description: "Focus the previous item",
	});
	useShortcut(
		enabled ? "enter" : null,
		() => (document.activeElement as HTMLElement | null)?.click(),
		{ description: "Open the focused item", when: isOnLink },
	);
	useShortcut(
		enabled && onState ? "s" : null,
		() => {
			const id = focusedId();
			if (id) onState?.(id);
		},
		{ description: "Change the focused item's state" },
	);
}
