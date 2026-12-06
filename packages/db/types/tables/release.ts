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
