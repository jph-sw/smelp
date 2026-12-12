/** Time someone spent on a work item, logged while its project tracks time. */
export type work_log = {
	id: string;
	issueId: string;
	/** NULL once the account that logged it is deleted. */
	userId: string | null;
	minutes: number;
	/** The calendar day the work was done, as YYYY-MM-DD. */
	day: string;
	note: string | null;
	createdAt: number;
	updatedAt: number;
};
