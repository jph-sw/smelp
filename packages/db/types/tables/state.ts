export const STATE_GROUP_COLORS = {
	backlog: "#94a3b8",
	unstarted: "#3b82f6",
	started: "#f59e0b",
	completed: "#22c55e",
	cancelled: "#ef4444",
} as const;
export type StateGroup = keyof typeof STATE_GROUP_COLORS;

// What a work item can be asked to have before it enters a state.
export const REQUIRED_FIELDS = [
	"assignee",
	"estimate",
	"dueDate",
	"priority",
	"label",
	"description",
	"cycle",
	"module",
] as const;
export type RequiredField = (typeof REQUIRED_FIELDS)[number];

/**
 * Who may move work items into a state: anyone who can write in the project,
 * project admins only, the item's assignee, or the people named in state_mover.
 * Project admins always may, whatever the setting.
 */
export const STATE_MOVABLE_BY = [
	"everyone",
	"admins",
	"assignee",
	"members",
] as const;
export type StateMovableBy = (typeof STATE_MOVABLE_BY)[number];

export type state = {
	id: string;
	value: string;
	name: string;
	color: string;
	group: string;
	projectId: string;
	isDefault: boolean;
	position: number;
	/** The most cards the board column should hold, or null for no limit. */
	wipLimit: number | null;
	movableBy: StateMovableBy;
	/**
	 * A JSON array of RequiredField. Left out of a new row, the column's default
	 * '[]' asks for nothing.
	 */
	requiredFields?: string;
};

/** A person named on a state whose movableBy is "members". */
export type state_mover = {
	stateId: string;
	userId: string;
};
