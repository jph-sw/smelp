import { DB, type tables, Utils } from "@smelp/db";
import { isMailEnabled, sendDigestEmail } from "./mail";
import { describe, readers } from "./notifications";
import { sendDueSavedSearches } from "./saved-search-subscriptions";

const sql = new DB().sqlite;
const utils = new Utils();

type NotificationType = tables["notification"]["type"];
type Digest = tables["email_digest"];

const DAY_MS = 24 * 60 * 60 * 1000;

export type DigestSettings = {
	frequency: "immediately" | Digest["frequency"];
	hour: number;
	weekday: number;
	timeZone: string | null;
	mentionsImmediate: boolean;
};

const IMMEDIATELY: DigestSettings = {
	frequency: "immediately",
	hour: 9,
	weekday: 1,
	timeZone: null,
	mentionsImmediate: true,
};

export function isTimeZone(timeZone: string) {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone });
		return true;
	} catch {
		return false;
	}
}

export async function digestSettingsFor(
	userId: string,
): Promise<DigestSettings> {
	const row = (
		await sql`SELECT * FROM email_digest WHERE userId = ${userId}`
	)[0] as Digest | undefined;
	if (!row) return IMMEDIATELY;
	return {
		frequency: row.frequency,
		hour: row.hour,
		weekday: row.weekday,
		timeZone: row.timeZone,
		mentionsImmediate: row.mentionsImmediate === 1,
	};
}

export async function changeDigestSettings(
	userId: string,
	settings: Omit<DigestSettings, "timeZone"> & { timeZone: string },
	now = Date.now(),
) {
	if (settings.frequency === "immediately") {
		// What was waiting is still in the inbox, and new events email right away.
		await sql.begin(async (tx) => {
			await tx`DELETE FROM email_digest WHERE userId = ${userId}`;
			await tx`DELETE FROM email_digest_entry WHERE userId = ${userId}`;
		});
	} else {
		// lastSentAt starts now, so the first digest comes at the next send time
		// rather than straight away.
		await sql`
			INSERT INTO email_digest ${sql({
				userId,
				frequency: settings.frequency,
				hour: settings.hour,
				weekday: settings.weekday,
				timeZone: settings.timeZone,
				mentionsImmediate: settings.mentionsImmediate ? 1 : 0,
				lastSentAt: now,
			})}
			ON CONFLICT (userId) DO UPDATE SET
				frequency = excluded.frequency,
				hour = excluded.hour,
				weekday = excluded.weekday,
				timeZone = excluded.timeZone,
				mentionsImmediate = excluded.mentionsImmediate
		`;
	}
	return digestSettingsFor(userId);
}

// The wall clock in timeZone at an instant, read back as if it were UTC.
function wallClock(at: number, timeZone: string) {
	const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> =
		Object.fromEntries(
			new Intl.DateTimeFormat("en-US", {
				timeZone,
				hourCycle: "h23",
				year: "numeric",
				month: "numeric",
				day: "numeric",
				hour: "numeric",
				minute: "numeric",
				second: "numeric",
			})
				.formatToParts(at)
				.map((part) => [part.type, Number(part.value)]),
		);
	const {
		year = 0,
		month = 1,
		day = 1,
		hour = 0,
		minute = 0,
		second = 0,
	} = parts;
	return Date.UTC(year, month - 1, day, hour, minute, second);
}

// The instant a wall-clock time in timeZone happens. A time skipped by a
// daylight saving change lands an hour off, which is fine for a digest.
function instantOf(wall: number, timeZone: string) {
	const offsetAt = (at: number) => wallClock(at, timeZone) - (at - (at % 1000));
	const guess = wall - offsetAt(wall);
	return wall - offsetAt(guess);
}

/** The newest scheduled send time at or before now. */
export function latestSendTime(
	now: number,
	digest: Pick<Digest, "frequency" | "hour" | "weekday" | "timeZone">,
) {
	const today = new Date(wallClock(now, digest.timeZone));
	const atHourToday = Date.UTC(
		today.getUTCFullYear(),
		today.getUTCMonth(),
		today.getUTCDate(),
		digest.hour,
	);
	for (let daysBack = 0; daysBack <= 7; daysBack += 1) {
		const wall = atHourToday - daysBack * DAY_MS;
		if (
			digest.frequency === "weekly" &&
			new Date(wall).getUTCDay() !== digest.weekday
		) {
			continue;
		}
		const at = instantOf(wall, digest.timeZone);
		if (at <= now) return at;
	}
	return Number.NEGATIVE_INFINITY;
}

/**
 * Keeps an email for the people who get a digest, and says who they are. The
 * rest are emailed right away. A mention still goes out at once for those who
 * asked for that.
 */
export async function holdForDigest(
	userIds: string[],
	entry: Omit<tables["email_digest_entry"], "userId" | "createdAt">,
) {
	if (userIds.length === 0 || !isMailEnabled()) return new Set<string>();
	const held = (
		(await sql`
			SELECT userId, mentionsImmediate FROM email_digest
			WHERE userId IN ${sql(userIds)}
		`) as Pick<Digest, "userId" | "mentionsImmediate">[]
	)
		.filter((row) => !(entry.type === "mention" && row.mentionsImmediate))
		.map(({ userId }) => userId);
	if (held.length === 0) return new Set<string>();

	const createdAt = Date.now();
	await sql`
		INSERT INTO email_digest_entry ${sql(
			held.map((userId) => ({ ...entry, userId, createdAt })),
		)}
		ON CONFLICT (userId, issueId) DO UPDATE SET
			type = CASE
				WHEN (CASE email_digest_entry.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 ELSE 1 END)
					> (CASE excluded.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 ELSE 1 END)
				THEN email_digest_entry.type ELSE excluded.type
			END,
			actorId = CASE
				WHEN (CASE email_digest_entry.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 ELSE 1 END)
					> (CASE excluded.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 ELSE 1 END)
				THEN email_digest_entry.actorId ELSE excluded.actorId
			END,
			actorLogin = CASE
				WHEN (CASE email_digest_entry.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 ELSE 1 END)
					> (CASE excluded.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 ELSE 1 END)
				THEN email_digest_entry.actorLogin ELSE excluded.actorLogin
			END,
			createdAt = excluded.createdAt
	`;
	return new Set(held);
}

type Waiting = {
	issueId: string;
	workspaceId: string;
	projectId: string;
	type: NotificationType;
	createdAt: number;
	title: string;
	projectName: string;
	actorName: string | null;
	readAt: number | null;
};

async function sendDigest(digest: Digest, now: number) {
	// Claimed before anything is sent, so a crash or a second run can't send the
	// same digest twice. A failed send loses it, but the inbox still has it all.
	const waiting = await sql.begin(async (tx) => {
		const claimed = await tx`
			UPDATE email_digest SET lastSentAt = ${now}
			WHERE userId = ${digest.userId} AND lastSentAt = ${digest.lastSentAt}
			RETURNING userId
		`;
		if (claimed.length === 0) return [];
		const rows = (await tx`
			SELECT
				e.issueId, e.workspaceId, e.projectId, e.type, e.createdAt,
				i.title, p.name AS projectName, COALESCE(a.displayName, e.actorLogin) AS actorName,
				n.readAt
			FROM email_digest_entry e
			JOIN issue i ON i.id = e.issueId AND i.deletedAt IS NULL
			JOIN project p ON p.id = e.projectId
			LEFT JOIN auth_user a ON a.id = e.actorId
			LEFT JOIN notification n ON n.userId = e.userId AND n.issueId = e.issueId
			WHERE e.userId = ${digest.userId} AND e.createdAt <= ${now}
				AND p.archivedAt IS NULL
			ORDER BY e.createdAt
		`) as Waiting[];
		// An archived project's entries go too, so unarchiving it later doesn't
		// send old news.
		await tx`
			DELETE FROM email_digest_entry
			WHERE userId = ${digest.userId} AND createdAt <= ${now}
		`;
		return rows;
	});

	// Anything read in the inbox since is old news.
	const unread = waiting.filter(
		(row) => row.readAt === null || row.readAt < row.createdAt,
	);
	const byProject = new Map<string, Waiting[]>();
	for (const row of unread) {
		byProject.set(row.projectId, [
			...(byProject.get(row.projectId) ?? []),
			row,
		]);
	}
	for (const [projectId, rows] of byProject) {
		const [recipient] = await readers([digest.userId], projectId);
		const first = rows[0];
		if (!recipient || !first) continue;
		const delivery = await sendDigestEmail({
			to: recipient.email,
			workspaceId: first.workspaceId,
			projectName: first.projectName,
			frequency: digest.frequency,
			items: rows.map((row) => ({
				issueId: row.issueId,
				summary: describe(row.type, row.actorName ?? "Someone", row.title),
			})),
		});
		if (delivery === "failed") {
			utils.logger.error("Couldn't email a notification digest");
		}
	}
}

let running: Promise<void> | null = null;

/** Sends every digest whose send time has come. Tests pass their own now. */
export function sendDueDigests(now = Date.now()) {
	running ??= (async () => {
		try {
			if (!isMailEnabled()) return;
			const digests = (await sql`SELECT * FROM email_digest`) as Digest[];
			for (const digest of digests) {
				try {
					if (digest.lastSentAt < latestSendTime(now, digest)) {
						await sendDigest(digest, now);
					}
				} catch (error) {
					utils.logger.error(
						`Couldn't send a notification digest: ${error instanceof Error ? error.message : error}`,
					);
				}
			}
		} finally {
			running = null;
		}
	})();
	return running;
}

/**
 * Checks every minute, and once at start for any missed while it was down.
 * Saved search emails go out on the same schedule.
 */
export function startEmailDigests() {
	const tick = () => {
		sendDueDigests();
		sendDueSavedSearches();
	};
	tick();
	setInterval(tick, 60 * 1000).unref?.();
}
