import { type MovingItem, stateChoices } from "../state-choices";
import { useCanMove } from "./state-transitions";

/**
 * For a project, a function that gives the states a picker offers when it moves
 * the given work items together: those every one of them may move to.
 */
export function useStateChoices(projectId: string) {
	const canMove = useCanMove(projectId);
	return <S extends { id: string }>(states: S[], items: MovingItem[]) =>
		stateChoices(states, items, canMove);
}
