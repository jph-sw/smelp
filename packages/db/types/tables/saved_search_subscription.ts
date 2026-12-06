import type { DigestFrequency } from "./email_digest";

/** Someone who gets a saved search's results by email on a schedule. */
export type saved_search_subscription = {
	savedSearchId: string;
	userId: string;
	frequency: DigestFrequency;
	/** The local hour it goes out, 0 to 23, in timeZone. */
	hour: number;
	/** 0 is Sunday. Only a weekly subscription uses it. */
	weekday: number;
	/** An IANA time zone, like "Europe/Berlin". */
	timeZone: string;
	/** 1 when an empty result sends nothing. */
	onlyWithResults: number;
	lastSentAt: number;
	createdAt: number;
};
