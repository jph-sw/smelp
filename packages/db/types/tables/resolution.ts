/** Why a closed work item was closed, from its project's own list. */
export type resolution = {
	id: string;
	projectId: string;
	name: string;
	/** The list's order. The first is what an item gets when it's closed without choosing. */
	position: number;
};

/** What every project starts with, in this order. */
export const DEFAULT_RESOLUTIONS = [
	"Done",
	"Won't do",
	"Duplicate",
	"Cannot reproduce",
] as const;
