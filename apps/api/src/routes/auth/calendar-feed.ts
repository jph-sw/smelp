import { DB, type tables } from "@smelp/db";
import { requireSession } from "../../lib/access";
import { appUrlFromHeaders } from "../../lib/app-url";
import { calendarFeedUrl } from "../../lib/calendar-feed";
import { createSecretToken, hashSecretToken } from "../../lib/tokens";
import { base } from "../../orpc";

const sql = new DB().sqlite;

/** When the person's calendar address was made, or null if they have none. Its token is never shown again. */
export const findCalendarFeed = base.handler(async ({ context }) => {
	const session = await requireSession(context.headers);
	const row = (
		await sql`SELECT createdAt FROM calendar_feed WHERE userId = ${session.userId}`
	)[0] as Pick<tables["calendar_feed"], "createdAt"> | undefined;
	return row ? { createdAt: row.createdAt } : null;
});

/** Makes a new calendar address. Any old one stops working at once. */
export const createCalendarFeed = base.handler(async ({ context }) => {
	const session = await requireSession(context.headers);
	const token = createSecretToken();
	const row: tables["calendar_feed"] = {
		userId: session.userId,
		secretHash: hashSecretToken(token),
		createdAt: Date.now(),
	};
	await sql`
		INSERT INTO calendar_feed ${sql(row)}
		ON CONFLICT (userId) DO UPDATE SET
			secretHash = excluded.secretHash,
			createdAt = excluded.createdAt
	`;
	return {
		createdAt: row.createdAt,
		url: calendarFeedUrl(appUrlFromHeaders(context.headers), token),
	};
});

export const removeCalendarFeed = base.handler(async ({ context }) => {
	const session = await requireSession(context.headers);
	await sql`DELETE FROM calendar_feed WHERE userId = ${session.userId}`;
	return { success: true };
});
