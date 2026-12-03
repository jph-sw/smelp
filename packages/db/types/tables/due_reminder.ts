/** The due date an assignee was last reminded about, one row per work item. */
export type due_reminder = {
	issueId: string;
	userId: string;
	/** A whole day as YYYY-MM-DD. */
	dueDate: string;
};
