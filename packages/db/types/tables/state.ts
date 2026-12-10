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
	/**
	 * A JSON array of RequiredField. Left out of a new row, the column's default
	 * '[]' asks for nothing.
	 */
	requiredFields?: string;
};
