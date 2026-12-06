import { DB } from "@smelp/db";

const sql = new DB().sqlite;

/*
  When work items started and were done, replayed from their status logs. The
  Insights page and the Created vs completed gadget both read it from here, so
  they count the same finishes:
  - An item is done when it sits in a completed state now. It was done at the
    last move into a completed state, so reopening and finishing again counts
    the second finish.
  - States are read by group, including deleted ones, so renaming or deleting a
    state doesn't change the numbers.
*/

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;

export type FlowItem = {
	id: string;
	state: string;
	createdAt: number;
};

export type StatusLog = {
	entityId: string;
	oldValue: string | null;
	newValue: string | null;
	createdAt: number;
};

/** When an item first started and when it was last done, from its status logs, oldest first. */
export function flowOf(
	item: FlowItem,
	logs: StatusLog[],
	groupOf: Map<string, string>,
) {
	const group = (state: string | null) =>
		groupOf.get(state ?? "") ?? "unstarted";
	const initial = group(logs[0]?.oldValue ?? item.state);
	let startedAt = initial === "started" ? item.createdAt : null;
	let doneAt = initial === "completed" ? item.createdAt : null;
	let current = initial;
	for (const log of logs) {
		const next = group(log.newValue);
		if (next === "started" && startedAt === null) startedAt = log.createdAt;
		if (next === "completed" && current !== "completed") doneAt = log.createdAt;
		if (next !== "completed") doneAt = null;
		current = next;
	}
	if (group(item.state) !== "completed") doneAt = null;
	return { startedAt, doneAt };
}

/** The flow of every item done now, in the order given. Items never done are left out. */
export async function flowsOfDone<Item extends FlowItem>(
	items: Item[],
	groupOf: Map<string, string>,
) {
	// Only items done now can have been done in any period.
	const done = items.filter((item) => groupOf.get(item.state) === "completed");
	const logs =
		done.length === 0
			? []
			: ((await sql`
					SELECT entityId, oldValue, newValue, createdAt FROM activity_logs
					WHERE entityType = 'issue'
						AND field = 'status'
						AND entityId IN ${sql(done.map((item) => item.id))}
					ORDER BY createdAt, rowid
				`) as StatusLog[]);
	const logsOf = new Map<string, StatusLog[]>();
	for (const log of logs) {
		const history = logsOf.get(log.entityId);
		if (history) history.push(log);
		else logsOf.set(log.entityId, [log]);
	}
	return done.map((item) => ({
		item,
		...flowOf(item, logsOf.get(item.id) ?? [], groupOf),
	}));
}

const dayOf = (time: number) => Math.floor(time / DAY_MS) * DAY_MS;

const mondayOf = (time: number) => {
	const day = Math.floor(time / DAY_MS);
	// 1970-01-01 was a Thursday, three days after a Monday.
	return (day - ((day + 3) % 7)) * DAY_MS;
};

export type Bucket = "day" | "week";

/**
 * How many of the times fall in each UTC day, or each week starting on Monday,
 * from the one holding `from` to the one holding `now`, oldest first.
 */
export function countsBy(
	bucket: Bucket,
	times: number[],
	from: number,
	now: number,
) {
	const startOf = bucket === "day" ? dayOf : mondayOf;
	const step = bucket === "day" ? DAY_MS : WEEK_MS;
	const counts = new Map<number, number>();
	for (let start = startOf(from); start <= now; start += step) {
		counts.set(start, 0);
	}
	for (const time of times) {
		const start = startOf(time);
		if (counts.has(start)) counts.set(start, (counts.get(start) ?? 0) + 1);
	}
	return [...counts].map(([start, count]) => ({
		start: new Date(start).toISOString().slice(0, 10),
		count,
	}));
}
