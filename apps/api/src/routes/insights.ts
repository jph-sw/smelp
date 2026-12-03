import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireProjectPermission } from "../lib/access";
import { stateGroupsOf } from "../lib/state-groups";
import { base } from "../orpc";

const sql = new DB().sqlite;

/*
  Flow numbers for one project, replayed from the status logs:
  - An item is done when it sits in a completed state now. It was done at the
    last move into a completed state, so reopening and finishing again counts
    the second finish.
  - Cycle time runs from the first move into a started state to done, and lead
    time from creation to done. Items that never passed a started state have a
    lead time but no cycle time.
  - States are read by group, including deleted ones, so renaming or deleting a
    state doesn't change the numbers.
  - Epics are left out: they hold no work of their own.
*/

export const INSIGHT_PERIODS = [30, 90, 180, 365] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const BLOCKED_LIMIT = 50;

/** Durations in whole milliseconds, or null when no item had one. */
export type FlowTime = {
	count: number;
	median: number | null;
	p85: number | null;
};

export type ProjectInsights = {
	days: number;
	/** The start of the period, in ms. */
	from: number;
	cycleTime: FlowTime;
	leadTime: FlowTime;
	/** Items done per week, weeks starting on Monday in UTC, oldest first. */
	throughput: { week: string; items: number }[];
	/** Open items blocked by another open item, oldest first. */
	blocked: {
		id: string;
		title: string;
		createdAt: number;
		/** When the oldest open blocker was linked. */
		blockedSince: number;
	}[];
	/** Open items and their story points per assignee, busiest first. */
	workload: {
		assignee: { id: string; name: string } | null;
		items: number;
		points: number;
	}[];
};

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

const OPEN = (group: string | undefined) =>
	group !== "completed" && group !== "cancelled";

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

/** Linear interpolation between the closest ranks, over values sorted ascending. */
export function percentile(sorted: number[], p: number): number | null {
	if (sorted.length === 0) return null;
	const rank = (sorted.length - 1) * p;
	const low = Math.floor(rank);
	const high = Math.ceil(rank);
	const a = sorted[low] as number;
	const b = sorted[high] as number;
	return a + (b - a) * (rank - low);
}

function flowTime(durations: number[]): FlowTime {
	const sorted = [...durations].sort((a, b) => a - b);
	const at = (p: number) => {
		const value = percentile(sorted, p);
		return value === null ? null : Math.round(value);
	};
	return { count: sorted.length, median: at(0.5), p85: at(0.85) };
}

const mondayOf = (time: number) => {
	const day = Math.floor(time / DAY_MS);
	// 1970-01-01 was a Thursday, three days after a Monday.
	return (day - ((day + 3) % 7)) * DAY_MS;
};

export function throughputOf(doneAts: number[], from: number, now: number) {
	const weeks = new Map<number, number>();
	for (let week = mondayOf(from); week <= now; week += WEEK_MS) {
		weeks.set(week, 0);
	}
	for (const doneAt of doneAts) {
		const week = mondayOf(doneAt);
		weeks.set(week, (weeks.get(week) ?? 0) + 1);
	}
	return [...weeks].map(([week, items]) => ({
		week: new Date(week).toISOString().slice(0, 10),
		items,
	}));
}

export const findProjectInsights = base
	.input(
		v.object({
			projectId: v.string(),
			days: v.optional(v.picklist(INSIGHT_PERIODS), 90),
		}),
	)
	.handler(async ({ input, context }): Promise<ProjectInsights> => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:read",
			{ public: true },
		);
		const now = Date.now();
		const from = now - input.days * DAY_MS;
		const groupOf = await stateGroupsOf(input.projectId);

		const items = (await sql`
			SELECT id, state, createdAt, assignee, estimate FROM issue
			WHERE projectId = ${input.projectId} AND type != 'epic'
				AND deletedAt IS NULL
		`) as (FlowItem & Pick<tables["issue"], "assignee" | "estimate">)[];

		// Only items done now can have been done in the period.
		const done = items.filter(
			(item) => groupOf.get(item.state) === "completed",
		);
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

		const cycleTimes: number[] = [];
		const leadTimes: number[] = [];
		const doneAts: number[] = [];
		for (const item of done) {
			const { startedAt, doneAt } = flowOf(
				item,
				logsOf.get(item.id) ?? [],
				groupOf,
			);
			if (doneAt === null || doneAt < from || doneAt > now) continue;
			doneAts.push(doneAt);
			leadTimes.push(doneAt - item.createdAt);
			if (startedAt !== null) cycleTimes.push(doneAt - startedAt);
		}

		const open = items.filter((item) => OPEN(groupOf.get(item.state)));
		const openIds = new Set(open.map((item) => item.id));
		const relations =
			open.length === 0
				? []
				: ((await sql`
						SELECT sourceId, targetId, createdAt FROM issue_relation
						WHERE type = 'blocks' AND targetId IN ${sql([...openIds])}
					`) as Pick<
						tables["issue_relation"],
						"sourceId" | "targetId" | "createdAt"
					>[]);
		const blockedSince = new Map<string, number>();
		for (const relation of relations) {
			if (!openIds.has(relation.sourceId)) continue;
			const since = blockedSince.get(relation.targetId);
			if (since === undefined || relation.createdAt < since) {
				blockedSince.set(relation.targetId, relation.createdAt);
			}
		}
		const blockedRows =
			blockedSince.size === 0
				? []
				: ((await sql`
						SELECT id, title, createdAt FROM issue
						WHERE id IN ${sql([...blockedSince.keys()])} AND deletedAt IS NULL
						ORDER BY createdAt, id
						LIMIT ${BLOCKED_LIMIT}
					`) as Pick<tables["issue"], "id" | "title" | "createdAt">[]);

		const loads = new Map<string | null, { items: number; points: number }>();
		for (const item of open) {
			const load = loads.get(item.assignee) ?? { items: 0, points: 0 };
			load.items += 1;
			load.points += item.estimate ?? 0;
			loads.set(item.assignee, load);
		}
		const assigneeIds = [...loads.keys()].filter((id) => id !== null);
		const users =
			assigneeIds.length === 0
				? []
				: ((await sql`
						SELECT id, displayName FROM auth_user WHERE id IN ${sql(assigneeIds)}
					`) as Pick<tables["auth_user"], "id" | "displayName">[]);
		const nameOf = new Map(users.map((user) => [user.id, user.displayName]));

		return {
			days: input.days,
			from,
			cycleTime: flowTime(cycleTimes),
			leadTime: flowTime(leadTimes),
			throughput: throughputOf(doneAts, from, now),
			blocked: blockedRows.map((row) => ({
				...row,
				blockedSince: blockedSince.get(row.id) as number,
			})),
			workload: [...loads]
				.map(([id, load]) => ({
					assignee:
						id === null ? null : { id, name: nameOf.get(id) ?? "Unknown" },
					...load,
				}))
				.sort(
					(a, b) =>
						b.items - a.items ||
						b.points - a.points ||
						(a.assignee?.name ?? "￿").localeCompare(b.assignee?.name ?? "￿"),
				),
		};
	});
