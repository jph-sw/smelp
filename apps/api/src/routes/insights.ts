import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireProjectPermission } from "../lib/access";
import { countsBy, DAY_MS, type FlowItem, flowsOfDone } from "../lib/flow";
import { stateGroupsOf } from "../lib/state-groups";
import { base } from "../orpc";

const sql = new DB().sqlite;

/*
  Flow numbers for one project, replayed from the status logs (see lib/flow.ts
  for when an item counts as done):
  - Cycle time runs from the first move into a started state to done, and lead
    time from creation to done. Items that never passed a started state have a
    lead time but no cycle time.
  - Epics are left out: they hold no work of their own.
*/

export const INSIGHT_PERIODS = [30, 90, 180, 365] as const;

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

const OPEN = (group: string | undefined) =>
	group !== "completed" && group !== "cancelled";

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

export function throughputOf(doneAts: number[], from: number, now: number) {
	return countsBy("week", doneAts, from, now).map(({ start, count }) => ({
		week: start,
		items: count,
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
			WHERE projectId = ${input.projectId} AND deletedAt IS NULL
				AND type NOT IN (
					SELECT name FROM issue_type
					WHERE projectId = ${input.projectId} AND kind = 'epic'
				)
		`) as (FlowItem & Pick<tables["issue"], "assignee" | "estimate">)[];

		const cycleTimes: number[] = [];
		const leadTimes: number[] = [];
		const doneAts: number[] = [];
		for (const { item, startedAt, doneAt } of await flowsOfDone(
			items,
			groupOf,
		)) {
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
