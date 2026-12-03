/** An old key of a work item that moved to another project, and where it went. */
export type issue_key_redirect = {
	oldId: string;
	issueId: string;
	movedAt: number;
};
