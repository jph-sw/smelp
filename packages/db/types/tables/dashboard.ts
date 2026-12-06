export type dashboard = {
	id: string;
	workspaceId: string;
	/** Who made it. Only they edit it. */
	userId: string;
	name: string;
	/** 1 when every workspace member may read it, 0 when only its owner does. */
	shared: number;
	createdAt: number;
	updatedAt: number;
};
