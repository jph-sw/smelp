import { DB, Utils } from "@smelp/db";
import { type Draft, deliver } from "./notifications";

const sql = new DB().sqlite;
const utils = new Utils();

// Reminders go out from this hour on, in the server's time zone (TZ), so nobody
// is pushed or emailed about tomorrow at midnight.
const REMIND_FROM_HOUR = 9;

const pad = (value: number) => String(value).padStart(2, "0");
const dayOf = (date: Date) =>
	`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

type Due = Pick<Draft, "issueId" | "projectId" | "title"> & {
	workspaceId: string;
	userId: string;
	dueDate: string;
};

async function remind(now: number) {
	const at = new Date(now);
	if (at.getHours() < REMIND_FROM_HOUR) return;
	const today = dayOf(at);
	const tomorrow = dayOf(
		new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1),
	);

	// Open items assigned to someone in a project that isn't archived, due today
	// or tomorrow, that nobody has reminded their assignee about for this due
	// date yet.
	const due = (await sql`
		SELECT
			i.id AS issueId, i.projectId, i.workspaceId, i.title,
			i.assignee AS userId, i.dueDate
		FROM issue i
		JOIN state s ON s.id = i.state
		JOIN project p ON p.id = i.projectId
		LEFT JOIN due_reminder r ON r.issueId = i.id AND r.userId = i.assignee
		WHERE i.assignee IS NOT NULL
			AND i.deletedAt IS NULL
			AND i.dueDate IN (${today}, ${tomorrow})
			AND s."group" NOT IN ('completed', 'cancelled')
			AND p.archivedAt IS NULL
			AND (r.dueDate IS NULL OR r.dueDate != i.dueDate)
	`) as Due[];
	if (due.length === 0) return;

	// Claimed before anything is sent, so a second run or a restart can't remind
	// anyone twice.
	const claimed = await sql.begin(async (tx) => {
		const won: Due[] = [];
		for (const item of due) {
			const rows = await tx`
				INSERT INTO due_reminder ${tx({
					issueId: item.issueId,
					userId: item.userId,
					dueDate: item.dueDate,
				})}
				ON CONFLICT (issueId, userId) DO UPDATE SET dueDate = excluded.dueDate
				WHERE due_reminder.dueDate != excluded.dueDate
				RETURNING issueId
			`;
			if (rows.length > 0) won.push(item);
		}
		return won;
	});

	// One item at a time: someone told about one item in a batch isn't told
	// about another in the same batch.
	for (const item of claimed) {
		await deliver(
			[
				{
					type: "due_soon",
					userIds: [item.userId],
					issueId: item.issueId,
					projectId: item.projectId,
					commentId: null,
					title: item.title,
				},
			],
			{
				workspaceId: item.workspaceId,
				actorId: null,
				actorLogin: null,
				actorName: "smelp",
			},
		);
	}
}

let running: Promise<void> | null = null;

/**
 * Reminds each assignee once about their open items due today or tomorrow.
 * Tests pass their own now.
 */
export function sendDueReminders(now = Date.now()) {
	running ??= (async () => {
		try {
			await remind(now);
		} catch (error) {
			utils.logger.error(
				`Couldn't send due date reminders: ${error instanceof Error ? error.message : error}`,
			);
		} finally {
			running = null;
		}
	})();
	return running;
}

/** Checks every minute, so an item due tomorrow is reminded about soon after it's set. */
export function startDueReminders() {
	sendDueReminders();
	setInterval(() => sendDueReminders(), 60 * 1000).unref?.();
}
