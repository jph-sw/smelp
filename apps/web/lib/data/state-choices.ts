import type { tables } from "@smelp/db";
import { createBlock, type MovingItem, stateChoices } from "../state-choices";
import { useMoveBlocker } from "./state-move-permission";
import { useCanMove } from "./state-transitions";

type State = tables["state"];

/**
 * For a project, a function that gives the states a picker offers when it moves
 * the given work items together: those every one of them may move to, each with
 * why the person on the page can't move them there, or null when they can.
 */
export function useStateChoices(projectId: string) {
	const canMove = useCanMove(projectId);
	const blocked = useMoveBlocker(projectId);
	return <S extends State>(states: S[], items: MovingItem[]) =>
		stateChoices(states, items, { canMove, blocked });
}

/**
 * For a project, a function that says why the person on the page can't create a
 * work item with the given assignee in a state, or null when they can.
 */
export function useCreateBlocker(projectId: string) {
	const blocked = useMoveBlocker(projectId);
	return (state: State, assignee: string | null) =>
		createBlock(state, assignee, blocked);
}
