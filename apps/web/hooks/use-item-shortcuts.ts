import { useShortcut } from "@ui-sdk/react/shortcuts";

// J and K move focus through the items in `ids`, top first, and stop at the
// ends. With nothing focused they start at the first item. Enter opens the
// focused item's link, and S, with `onState`, opens the focused item's state.
// The other field keys are `useItemFieldShortcuts`, for the focused item.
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
	useItemFieldShortcuts({
		enabled,
		target: focusedId,
		subject: "the focused item",
		onState,
	});
}

// S, A, P and L open the target item's state, assignee, priority and labels,
// and I assigns it to the signed-in user. Each key is registered only with its
// handler, and does nothing while there's no target.
export function useItemFieldShortcuts({
	enabled = true,
	target,
	subject = "the item",
	onState,
	onAssignee,
	onPriority,
	onLabels,
	onAssignToMe,
}: {
	enabled?: boolean;
	target: () => string | null;
	/** How the shortcuts dialog names the item, like "the focused item". */
	subject?: string;
	onState?: (id: string) => void;
	onAssignee?: (id: string) => void;
	onPriority?: (id: string) => void;
	onLabels?: (id: string) => void;
	onAssignToMe?: (id: string) => void;
}) {
	const on = (handler: ((id: string) => void) | undefined) => () => {
		const id = target();
		if (id) handler?.(id);
	};
	const keys = (key: string, handler: unknown) =>
		enabled && handler ? key : null;
	useShortcut(keys("s", onState), on(onState), {
		description: `Change ${subject}'s state`,
	});
	useShortcut(keys("a", onAssignee), on(onAssignee), {
		description: `Change ${subject}'s assignee`,
	});
	useShortcut(keys("p", onPriority), on(onPriority), {
		description: `Change ${subject}'s priority`,
	});
	useShortcut(keys("l", onLabels), on(onLabels), {
		description: `Change ${subject}'s labels`,
	});
	useShortcut(keys("i", onAssignToMe), on(onAssignToMe), {
		description: `Assign ${subject} to me`,
	});
}
