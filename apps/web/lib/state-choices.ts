// Which states a picker offers when it moves one or more work items, by the
// project's workflow rules. The API enforces the rules; this only keeps a
// picker from offering a move it would refuse.

/** A work item as a state picker sees it. */
export type MovingItem = { state: string; assignee: string | null };

/** Why a state can't be picked: a short hint to show and the full sentence. */
export type MoveBlock = { hint: string; reason: string };

export type StateChoice<S> = { state: S; block: MoveBlock | null };

/**
 * The states, in their order, that every one of `items` may move to under the
 * project's allowed moves, each with why the person can't move the items into
 * it, or null when they can. A state an item is already in is never a move for
 * it, so a state some items are in stays on offer when the others may join it.
 */
export function stateChoices<S extends { id: string }>(
	states: S[],
	items: MovingItem[],
	rules: {
		canMove: (from: string, to: string) => boolean;
		blocked: (state: S, assignee: string | null) => MoveBlock | null;
	},
): StateChoice<S>[] {
	const from = [...new Set(items.map((item) => item.state))];
	return states
		.filter((state) => from.every((id) => rules.canMove(id, state.id)))
		.map((state) => ({
			state,
			block:
				items
					.filter((item) => item.state !== state.id)
					.map((item) => rules.blocked(state, item.assignee))
					.find((block) => block !== null) ?? null,
		}));
}

/**
 * Why the person can't create a work item in a state, or null when they can.
 * Creating isn't a move between states, and a new item may always start in the
 * project's default state, where new items land.
 */
export function createBlock<S extends { isDefault: boolean }>(
	state: S,
	assignee: string | null,
	blocked: (state: S, assignee: string | null) => MoveBlock | null,
): MoveBlock | null {
	return state.isDefault ? null : blocked(state, assignee);
}
