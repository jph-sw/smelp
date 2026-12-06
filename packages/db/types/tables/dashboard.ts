export type dashboard = {
	id: string;
	workspaceId: string;
	/** Who made it. They edit it, and so do workspace admins once it's shared. */
	userId: string;
	name: string;
	/** 1 when every workspace member (and, on a public workspace, any reader) may read it, 0 when only its owner does. */
	shared: number;
	createdAt: number;
	updatedAt: number;
};
