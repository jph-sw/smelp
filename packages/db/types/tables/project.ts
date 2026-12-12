export type project = {
	id: string;
	name: string;
	description: string | null;
	access: "public" | "private";
	leadUserId: string | null;
	defaultAssigneeUserId: string | null;
	image: string | null;
	icon: string;
	workspaceId: string;
	spaceId: string;
	createdBy: string;
	createdAt: number;
	updatedAt: number;
	/** Set while the project is archived (read-only); NULL otherwise. */
	archivedAt: number | null;
	archivedBy: string | null;
	/** The board background's address, or NULL when the board has none. */
	backgroundImage: string | null;
	/** 1 when the board opens on the current cycle if no cycle is chosen; 0 otherwise. */
	boardOpensOnCurrentCycle: number;
	/** 1 when signed-in people outside the project may send reports to its triage queue; 0 otherwise. */
	intake: number;
	/** 1 when visitors who aren't signed in may send reports too, while intake is on; 0 otherwise. */
	anonymousIntake: number;
	/** 1 when members log time spent on the project's work items; 0 otherwise. */
	timeTracking: number;
};

export type project_background = {
	projectId: string;
	contentType: string;
	data: Uint8Array;
	updatedAt: number;
};
