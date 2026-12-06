export type saved_search = {
	id: string;
	workspaceId: string;
	/** Who saved it. Only they see a personal search. */
	userId: string;
	name: string;
	/** The search query as typed, run through the work item search when opened. */
	query: string;
	/** 1 when every workspace member sees it, 0 when only its creator does. */
	shared: number;
	createdAt: number;
	updatedAt: number;
};
