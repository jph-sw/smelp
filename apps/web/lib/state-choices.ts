// Which states a picker offers when it moves one or more work items, by the
// project's workflow rules. The API enforces the rules; this only keeps a
// picker from offering a move it would refuse.

/** A work item as a state picker sees it. */
export type MovingItem = { state: string };

/**
 * The states, in their order, that every one of `items` may move to under the
 * project's allowed moves. A state an item is already in counts as allowed for
 * it, so a state some items are in stays on offer when the others may join it.
 */
export function stateChoices<S extends { id: string }>(
	states: S[],
	items: MovingItem[],
	canMove: (from: string, to: string) => boolean,
): S[] {
	const from = [...new Set(items.map((item) => item.state))];
	return states.filter((state) => from.every((id) => canMove(id, state.id)));
}
