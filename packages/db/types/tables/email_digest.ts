import type { NotificationType } from "./notification";

export type DigestFrequency = "daily" | "weekly";

/** Someone who gets their notification emails as a digest. No row: immediately. */
export type email_digest = {
	userId: string;
	frequency: DigestFrequency;
	/** The local hour it goes out, 0 to 23, in timeZone. */
	hour: number;
	/** 0 is Sunday. Only a weekly digest uses it. */
	weekday: number;
	/** An IANA time zone, like "Europe/Berlin". */
	timeZone: string;
	/** 1 when mentions still arrive by email right away. */
	mentionsImmediate: number;
	lastSentAt: number;
};

/** A notification waiting for its person's next digest, one per work item. */
export type email_digest_entry = {
	userId: string;
	issueId: string;
	workspaceId: string;
	projectId: string;
	type: NotificationType;
	actorId: string | null;
	/** The forge login behind it when nobody in smelp caused it. */
	actorLogin: string | null;
	createdAt: number;
};
