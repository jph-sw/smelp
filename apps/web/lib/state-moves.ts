/** A move a project allows: an item in `from` may go to `to`. */
export type Transition = { from: string; to: string };

/**
 * Whether the project's rules let an item move from one state to another. No
 * rules allow every move, and staying put is never a move.
 */
export function canMove(transitions: Transition[], from: string, to: string) {
	return (
		from === to ||
		transitions.length === 0 ||
		transitions.some((move) => move.from === from && move.to === to)
	);
}
