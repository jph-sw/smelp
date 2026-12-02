export type saved_view = {
	id: string;
	projectId: string;
	/** Who saved it. Only they see a personal view. */
	userId: string;
	name: string;
	/** 1 when every project member sees it, 0 when only its creator does. */
	shared: number;
	/** The board's search params, as a JSON object. */
	search: string;
	createdAt: number;
	updatedAt: number;
};
