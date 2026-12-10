import type { StateMovableBy } from "@smelp/db";
import { useQuery } from "@tanstack/react-query";
import { orpc } from "../orpc";
import {
	type MovableState,
	moveBlockedHint,
	moveBlockedReason,
} from "../state-move-permission";
import { useWorkspaceViewer } from "../workspace-viewer";
import { projectMembersQueryOptions } from "./project-members";

/**
 * For a project, a function that says why the person on the page can't move an
 * item with the given assignee into a state, or null when they can. It reads the
 * project's members from the cache the page already filled, without suspending.
 */
export function useMoveBlocker(projectId: string) {
	const viewer = useWorkspaceViewer();
	const { data: members = [] } = useQuery(
		projectMembersQueryOptions({ projectId }),
	);
	const userId = viewer.user?.id;
	const role = members.find((member) => member.userId === userId)?.role;
	const who = {
		userId,
		isAdmin: viewer.mode === "instanceAdmin" || role === "admin",
	};
	return (state: MovableState, assignee: string | null) => {
		const hint = moveBlockedHint(state, who, assignee);
		return hint === null
			? null
			: { hint, reason: moveBlockedReason(state, members) };
	};
}

export type MoveBlocker = ReturnType<typeof useMoveBlocker>;

export const setStateMovableBy = (input: {
	id: string;
	movableBy: StateMovableBy;
	userIds?: string[];
}) => orpc.state.setMovableBy(input);
