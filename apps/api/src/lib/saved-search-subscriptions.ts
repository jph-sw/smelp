import { DB, type tables, Utils } from "@smelp/db";
import { runIssueSearch } from "../routes/issues";
import { membership } from "./access";
import { latestSendTime } from "./email-digest";
import { isMailEnabled, sendSavedSearchEmail } from "./mail";

const sql = new DB().sqlite;
const utils = new Utils();

type Subscription = tables["saved_search_subscription"];

// The same cap as the search itself, so a full page means there may be more.
const RESULT_LIMIT = 50;

type Due = Subscription & {
	workspaceId: string;
	ownerId: string;
	name: string;
	query: string;
	shared: number;
	email: string;
};

// The subscriber's calendar day, for is:overdue and cycle:current.
const dayIn = (now: number, timeZone: string) =>
	new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);

async function send(subscription: Due, now: number) {
	// Claimed before anything is sent, so a crash or a second run can't send it
	// twice. A failed send loses this one; the next comes at its next time.
	const claimed = await sql`
		UPDATE saved_search_subscription SET lastSentAt = ${now}
		WHERE savedSearchId = ${subscription.savedSearchId}
			AND userId = ${subscription.userId}
			AND lastSentAt = ${subscription.lastSentAt}
		RETURNING userId
	`;
	if (claimed.length === 0) return;

	// Unsharing removes other people's subscriptions; this covers a race with it.
	if (
		subscription.shared === 0 &&
		subscription.userId !== subscription.ownerId
	) {
		return;
	}
	const workspace = (
		await sql`SELECT * FROM workspace WHERE id = ${subscription.workspaceId}`
	)[0] as tables["workspace"] | undefined;
	// Someone who has left the workspace gets nothing, but keeps the row in case
	// they come back.
	if (
		!workspace ||
		!(await membership(
			{ kind: "user", userId: subscription.userId },
			workspace.spaceId,
		))
	) {
		return;
	}

	// Run as the subscriber, so they only ever get items they can read.
	const results = await runIssueSearch(subscription.userId, workspace, {
		query: subscription.query,
		today: dayIn(now, subscription.timeZone),
	});
	if (results.length === 0 && subscription.onlyWithResults === 1) return;

	const delivery = await sendSavedSearchEmail({
		to: subscription.email,
		workspaceId: workspace.id,
		searchName: subscription.name,
		query: subscription.query,
		frequency: subscription.frequency,
		items: results.map((issue) => ({
			key: issue.id,
			title: issue.title,
			state: issue.stateName,
			assignee: issue.assigneeName,
		})),
		capped: results.length >= RESULT_LIMIT,
	});
	if (delivery === "failed") {
		utils.logger.error("Couldn't email a saved search's results");
	}
}

let running: Promise<void> | null = null;

/** Sends every saved search email whose time has come. Tests pass their own now. */
export function sendDueSavedSearches(now = Date.now()) {
	running ??= (async () => {
		try {
			if (!isMailEnabled()) return;
			const subscriptions = (await sql`
				SELECT
					sub.*, s.workspaceId, s.userId AS ownerId, s.name, s.query, s.shared,
					u.email
				FROM saved_search_subscription sub
				JOIN saved_search s ON s.id = sub.savedSearchId
				JOIN auth_user u ON u.id = sub.userId
			`) as Due[];
			for (const subscription of subscriptions) {
				try {
					if (subscription.lastSentAt < latestSendTime(now, subscription)) {
						await send(subscription, now);
					}
				} catch (error) {
					utils.logger.error(
						`Couldn't send a saved search's results: ${error instanceof Error ? error.message : error}`,
					);
				}
			}
		} finally {
			running = null;
		}
	})();
	return running;
}
