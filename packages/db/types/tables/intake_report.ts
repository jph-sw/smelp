export const INTAKE_STATUSES = ["pending", "accepted", "declined"] as const;
export type IntakeStatus = (typeof INTAKE_STATUSES)[number];

export type intake_report = {
	id: string;
	projectId: string;
	/** Who sent it, not necessarily a project member. NULL for a visitor who wasn't signed in. */
	reporterId: string | null;
	title: string;
	description: string;
	/** Pending reports wait in triage; accepted and declined ones are kept as a record. */
	status: IntakeStatus;
	/** The work item it became, once accepted. */
	issueId: string | null;
	reviewedBy: string | null;
	reviewedAt: number | null;
	createdAt: number;
};
