export type NotificationType =
	| "approval_requested"
	| "assigned"
	| "automation"
	| "comment"
	| "due_soon"
	| "intake_report"
	| "mention"
	| "reply"
	| "status_changed";

export type notification = {
	id: string;
	userId: string;
	workspaceId: string;
	type: NotificationType;
	actorId: string | null;
	/** The forge login behind it when nobody in smelp caused it. */
	actorLogin: string | null;
	/** NULL for "intake_report": one row per person per project triage queue. */
	issueId: string | null;
	projectId: string;
	commentId: string | null;
	title: string;
	createdAt: number;
	readAt: number | null;
};
