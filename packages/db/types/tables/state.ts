export const STATE_GROUP_COLORS = {
	backlog: "#94a3b8",
	unstarted: "#3b82f6",
	started: "#f59e0b",
	completed: "#22c55e",
	cancelled: "#ef4444",
} as const;
export type StateGroup = keyof typeof STATE_GROUP_COLORS;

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
};
