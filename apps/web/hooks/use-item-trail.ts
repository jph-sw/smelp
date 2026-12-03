import { useLocation, useNavigate } from "@tanstack/react-router";
import { useShortcut } from "@ui-sdk/react/shortcuts";

declare module "@tanstack/react-router" {
	interface HistoryState {
		/**
		 * The items of the list or board an item was opened from, in the order
		 * shown there, which J and K on the item page step through.
		 */
		itemTrail?: readonly string[];
	}
}

/** History state for a link that opens one of `ids`, the items shown in order. */
export const itemTrailState = (ids: readonly string[]) => ({ itemTrail: ids });

// On an item page, J opens the next and K the previous item of the list or
// board it was opened from. Opened from anywhere else, they do nothing.
export function useItemTrail(workspaceId: string, issueId: string) {
	const trail = useLocation({ select: (location) => location.state.itemTrail });
	const navigate = useNavigate();
	const at = trail ? trail.indexOf(issueId) : -1;
	const open = (by: number) => {
		const id = trail?.[at + by];
		if (!trail || !id) return;
		navigate({
			to: "/$id/browse/$issueId",
			params: { id: workspaceId, issueId: id },
			state: itemTrailState(trail),
		});
	};
	useShortcut(at !== -1 ? "j" : null, () => open(1), {
		description: "Open the next item",
	});
	useShortcut(at !== -1 ? "k" : null, () => open(-1), {
		description: "Open the previous item",
	});
}
