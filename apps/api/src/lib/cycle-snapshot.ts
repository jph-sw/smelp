import type { SQL } from "bun";

export const todayUtc = () => new Date().toISOString().slice(0, 10);

/**
 * Records what the cycles that are over hold now, unless they were frozen already.
 * An empty one waits, so a cycle created in the past can still be filled.
 *
 * Runs when cycles are read, and inside any write that changes an item's cycle,
 * state or estimate or deletes it, before the change, so the velocity a cycle
 * ended with isn't computed from later edits.
 */
export async function freezeCompleted(
	db: SQL,
	cycleIds: (string | null)[],
	today = todayUtc(),
) {
	const ids = [...new Set(cycleIds.filter((id) => id !== null))];
	if (ids.length === 0) return;
	await db`
		INSERT OR IGNORE INTO cycle_snapshot
			(cycleId, committedItems, committedPoints, completedItems, completedPoints, frozenAt)
		SELECT
			cycle.id,
			COUNT(CASE WHEN state."group" <> 'cancelled' THEN 1 END),
			TOTAL(CASE WHEN state."group" <> 'cancelled' THEN issue.estimate END),
			COUNT(CASE WHEN state."group" = 'completed' THEN 1 END),
			TOTAL(CASE WHEN state."group" = 'completed' THEN issue.estimate END),
			${Date.now()}
		FROM cycle
		LEFT JOIN issue ON issue.cycleId = cycle.id AND issue.deletedAt IS NULL
		LEFT JOIN state ON state.id = issue.state
		WHERE cycle.id IN ${db(ids)} AND cycle.endDate < ${today}
		GROUP BY cycle.id
		HAVING COUNT(issue.id) > 0
	`;
}
