export type NotificationType =
	| "assigned"
	| "comment"
	| "due_soon"
	| "mention"
	| "status_changed";

export type notification = {
	id: string;
	userId: string;
	workspaceId: string;
	type: NotificationType;
	actorId: string | null;
	/** The forge login behind it when nobody in smelp caused it. */
	actorLogin: string | null;
	issueId: string;
	projectId: string;
	commentId: string | null;
	title: string;
	createdAt: number;
	readAt: number | null;
};
