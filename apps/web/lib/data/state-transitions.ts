import { queryOptions, useQuery } from "@tanstack/react-query";
import { orpc } from "../orpc";
import { canMove, type Transition } from "../state-moves";

export { canMove, type Transition };

export const stateTransitionsQueryOptions = ({
	projectId,
}: {
	projectId: string;
}) =>
	queryOptions({
		queryKey: ["state-transitions", projectId],
		queryFn: () => orpc.stateTransitions.find({ projectId }),
	});

export const setStateTransitions = (input: {
	projectId: string;
	transitions: Transition[];
}) => orpc.stateTransitions.set(input);

/**
 * The project's rules as a check. Until they load, every move looks allowed;
 * the server refuses one that isn't.
 */
export function useCanMove(projectId: string | undefined) {
	const { data } = useQuery({
		...stateTransitionsQueryOptions({ projectId: projectId ?? "" }),
		enabled: Boolean(projectId),
	});
	const transitions = data ?? [];
	return (from: string, to: string) => canMove(transitions, from, to);
}

/** The states an item in `from` may move to, itself included, in their order. */
export function useAllowedStates<T extends { id: string; projectId: string }>(
	states: T[],
	from: string,
) {
	const allowed = useCanMove(states[0]?.projectId);
	return states.filter((state) => allowed(from, state.id));
}
