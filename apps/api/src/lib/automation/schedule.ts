import { DB, type ScheduledTrigger, type tables, Utils } from "@smelp/db";
import type { SQL } from "bun";
import * as v from "valibot";
import { prepareIssueSearch } from "../../routes/issues";
import { type AutomationRule, readRule, runRule } from "../automation";
import { readers } from "../notifications";

const sql = new DB().sqlite;
const utils = new Utils();

/** The most items one rule acts on in one run. The rest wait for the next run. */
export const MAX_ITEMS_PER_RUN = 200;

const Hour = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(23));

/** The scheduled and due-date triggers, as a rule takes them. */
export const SCHEDULED_TRIGGER_SCHEMAS = [
	v.object({
		type: v.literal("schedule"),
		frequency: v.literal("daily"),
		hour: Hour,
	}),
	v.object({
		type: v.literal("schedule"),
		frequency: v.literal("weekly"),
		weekday: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(6)),
		hour: Hour,
	}),
	v.object({
		type: v.literal("due_date"),
		days: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(365)),
		when: v.picklist(["before", "after"]),
		hour: Hour,
	}),
] as const;

type Schedule = Extract<ScheduledTrigger, { type: "schedule" }>;
type DueDate = Extract<ScheduledTrigger, { type: "due_date" }>;

// Hours and days are the server's (TZ), like due date reminders.
const pad = (value: number) => String(value).padStart(2, "0");
const dayOf = (date: Date) =>
	`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const shiftDay = (day: string, days: number) => {
	const [year, month, date] = day.split("-").map(Number) as [
		number,
		number,
		number,
	];
	return dayOf(new Date(year, month - 1, date + days));
};

/** The newest daily or weekly slot at or before now. */
export function latestSlot(trigger: Schedule, now: number) {
	const at = new Date(now);
	const back =
		trigger.frequency === "weekly"
			? (at.getDay() - trigger.weekday + 7) % 7
			: 0;
	const step = trigger.frequency === "weekly" ? 7 : 1;
	let slot = new Date(
		at.getFullYear(),
		at.getMonth(),
		at.getDate() - back,
		trigger.hour,
	);
	if (slot.getTime() > now) {
		slot = new Date(
			slot.getFullYear(),
			slot.getMonth(),
			slot.getDate() - step,
			trigger.hour,
		);
	}
	return slot.getTime();
}

/**
 * The items a rule runs on: those matching its conditions, searched as the
 * rule's creator, oldest change first, at most MAX_ITEMS_PER_RUN. narrow adds
 * a condition of the trigger's own. Null when the creator can't read the
 * project any more.
 */
async function matchingItems(
	rule: AutomationRule,
	today: string,
	narrow: SQL.Query<unknown> = sql`1`,
) {
	if (!rule.createdBy) return null;
	if ((await readers([rule.createdBy], rule.projectId)).length === 0)
		return null;
	const [workspace] = (await sql`
		SELECT workspace.* FROM workspace
		JOIN project ON project.workspaceId = workspace.id
		WHERE project.id = ${rule.projectId}
	`) as tables["workspace"][];
	if (!workspace) return null;
	const query = rule.conditions.query?.trim() ?? "";
	const search =
		query === ""
			? null
			: await prepareIssueSearch(rule.createdBy, workspace, {
					query,
					projectId: rule.projectId,
					today,
				});
	const rows = (await sql`
		SELECT issue.id, issue.dueDate FROM issue
		JOIN project ON project.id = issue.projectId
		JOIN state ON state.id = issue.state
		${search ? search.join : sql``}
		WHERE issue.projectId = ${rule.projectId}
			AND issue.deletedAt IS NULL
			AND project.archivedAt IS NULL
			AND ${search ? search.matches : sql`1`}
			AND ${search ? search.readable : sql`1`}
			AND ${narrow}
		ORDER BY issue.updatedAt, issue.id
		LIMIT ${MAX_ITEMS_PER_RUN}
	`) as Pick<tables["issue"], "id" | "dueDate">[];
	return rows;
}

async function runOn(rule: AutomationRule, issueIds: string[], today: string) {
	for (const issueId of issueIds) {
		await runRule(
			rule,
			{
				type: rule.trigger.type,
				issueId,
				projectId: rule.projectId,
				fits: async () => true,
				chain: null,
				today,
			},
			1,
		);
	}
}

/**
 * Runs a scheduled rule once for its newest slot, if it hasn't run for it. A
 * rule never runs for a slot before it was made, and a run missed while the
 * server was down runs once, for the newest slot only.
 */
async function runSchedule(
	rule: AutomationRule,
	trigger: Schedule,
	now: number,
	today: string,
) {
	const slot = latestSlot(trigger, now);
	if (slot < rule.createdAt) return;
	// Claimed before anything runs, so a second timer or a restart can't run
	// the slot again.
	const claimed = await sql`
		INSERT INTO automation_schedule ${sql({ ruleId: rule.id, lastSlot: slot })}
		ON CONFLICT (ruleId) DO UPDATE SET lastSlot = excluded.lastSlot
		WHERE automation_schedule.lastSlot < excluded.lastSlot
		RETURNING ruleId
	`;
	if (claimed.length === 0) return;
	const items = await matchingItems(rule, today);
	if (items === null) {
		utils.logger.warn(
			`Automation rule ${rule.id} didn't run: the person who made it can no longer read its project.`,
		);
		return;
	}
	await runOn(
		rule,
		items.map((item) => item.id),
		today,
	);
}

/**
 * Runs a due-date rule on the items whose day to fire, their due date moved by
 * the rule's days, has come, once per item per due date. Days before the rule
 * was made don't count, so a new rule doesn't fire on every old item.
 */
async function runDueDate(
	rule: AutomationRule,
	trigger: DueDate,
	now: number,
	today: string,
) {
	const at = new Date(now);
	const day = shiftDay(dayOf(at), at.getHours() >= trigger.hour ? 0 : -1);
	const offset = trigger.when === "before" ? trigger.days : -trigger.days;
	const latest = shiftDay(day, offset);
	const earliest = shiftDay(dayOf(new Date(rule.createdAt)), offset);
	if (latest < earliest) return;
	const items = await matchingItems(
		rule,
		today,
		sql`issue.dueDate IS NOT NULL
			AND issue.dueDate BETWEEN ${earliest} AND ${latest}
			AND NOT EXISTS (
				SELECT 1 FROM automation_due_fired fired
				WHERE fired.ruleId = ${rule.id}
					AND fired.issueId = issue.id
					AND fired.dueDate = issue.dueDate
			)`,
	);
	if (items === null || items.length === 0) return;
	const claimed = await sql.begin(async (tx) => {
		const won: string[] = [];
		for (const item of items) {
			const rows = await tx`
				INSERT INTO automation_due_fired ${tx({
					ruleId: rule.id,
					issueId: item.id,
					dueDate: item.dueDate,
				})}
				ON CONFLICT (ruleId, issueId) DO UPDATE SET dueDate = excluded.dueDate
				WHERE automation_due_fired.dueDate != excluded.dueDate
				RETURNING issueId
			`;
			if (rows.length > 0) won.push(item.id);
		}
		return won;
	});
	await runOn(rule, claimed, today);
}

async function runAll(now: number) {
	const rows = (await sql`
		SELECT * FROM automation_rule
		WHERE enabled = 1
			AND json_extract("trigger", '$.type') IN ('schedule', 'due_date')
		ORDER BY createdAt, id
	`) as tables["automation_rule"][];
	// Relative dates in a search count from the day the search page uses.
	const today = new Date(now).toISOString().slice(0, 10);
	for (const rule of rows.map(readRule)) {
		try {
			if (rule.trigger.type === "schedule") {
				await runSchedule(rule, rule.trigger, now, today);
			} else if (rule.trigger.type === "due_date") {
				await runDueDate(rule, rule.trigger, now, today);
			}
		} catch (error) {
			utils.logger.error(
				`Automation rule ${rule.id} couldn't run on schedule: ${error instanceof Error ? error.message : error}`,
			);
		}
	}
}

let running: Promise<void> | null = null;

/** Runs every scheduled and due-date rule that is due. Tests pass their own now. */
export function runScheduledRules(now = Date.now()) {
	running ??= (async () => {
		try {
			await runAll(now);
		} finally {
			running = null;
		}
	})();
	return running;
}

/** Checks every minute, on start too, so a slot missed while down runs right away. */
export function startScheduledRules() {
	runScheduledRules();
	setInterval(() => runScheduledRules(), 60 * 1000).unref?.();
}
