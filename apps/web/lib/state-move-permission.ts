import type { ProjectMember, StateMovableBy, tables } from "@smelp/db";

// Who may move work items into a state. The API enforces this; here it only
// disables the states someone can't move an item to, with a hint saying why.

export type MovableState = Pick<
	tables["state"],
	"id" | "name" | "movableBy"
> & {
	/** The people named when movableBy is "members". */
	moverIds?: string[];
};

export const MOVABLE_BY_ITEMS: { label: string; value: StateMovableBy }[] = [
	{ label: "Everyone who can edit", value: "everyone" },
	{ label: "Project admins only", value: "admins" },
	{ label: "The item's assignee", value: "assignee" },
	{ label: "Named members", value: "members" },
];

/** A short hint for a state the person can't move an item to, or null if they can. */
export function moveBlockedHint(
	state: MovableState,
	who: { userId: string | undefined; isAdmin: boolean },
	assignee: string | null,
): string | null {
	if (state.movableBy === "everyone" || who.isAdmin) return null;
	switch (state.movableBy) {
		case "admins":
			return "Admins only";
		case "assignee":
			return who.userId !== undefined && assignee === who.userId
				? null
				: "Assignee only";
		case "members":
			return who.userId !== undefined &&
				(state.moverIds ?? []).includes(who.userId)
				? null
				: "Named members only";
	}
}

/** The full sentence for a refused move, like the API's error. */
export function moveBlockedReason(
	state: MovableState,
	members: Pick<ProjectMember, "userId" | "displayName">[],
) {
	const listed = (state.moverIds ?? [])
		.map((id) => members.find((member) => member.userId === id)?.displayName)
		.filter((name) => name !== undefined);
	const names = listed.join(", ");
	const who =
		state.movableBy === "assignee"
			? "the item's assignee and project admins"
			: state.movableBy === "members" && names !== ""
				? `${names} and project admins`
				: "project admins";
	return `Only ${who} can move work items to ${state.name}.`;
}
