export const RELEASE_STATUSES = ["unreleased", "released", "archived"] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];

/** A version a project ships, like "2.4". */
export type release = {
	id: string;
	projectId: string;
	/** Used once per project, whatever its case. */
	name: string;
	description: string;
	/** A day, as YYYY-MM-DD. */
	startDate: string | null;
	/** A day, as YYYY-MM-DD. Marking the release released fills it when it is open. */
	releaseDate: string | null;
	status: ReleaseStatus;
	/** Where the release sits in the project's list, from 0. */
	position: number;
	createdAt: number;
	createdBy: string | null;
	updatedAt: number;
};

export const ISSUE_RELEASE_KINDS = ["fix", "affects"] as const;
/** "fix": the release ships the work. "affects": a bug was found in it. */
export type IssueReleaseKind = (typeof ISSUE_RELEASE_KINDS)[number];

/** A work item's link to a release of its project. */
export type issue_release = {
	issueId: string;
	releaseId: string;
	kind: IssueReleaseKind;
};
