import { ORPCError } from "@orpc/server";
import {
	type AutomationAction,
	type AutomationConditions,
	type AutomationRuleAction,
	type AutomationTrigger,
	DB,
	DEFAULTS,
	type tables,
} from "@smelp/db";
import * as v from "valibot";
import { requireProjectPermission } from "../lib/access";
import { readRule, ruleProblems } from "../lib/automation";
import {
	NOTIFY_ACTION_SCHEMAS,
	requireValidNotifyActions,
} from "../lib/automation/notify";
import { SCHEDULED_TRIGGER_SCHEMAS } from "../lib/automation/schedule";
import { Day } from "../lib/day";
import { base } from "../orpc";
import { prepareIssueSearch } from "./issues";

const sql = new DB().sqlite;

const NonEmpty = v.pipe(v.string(), v.minLength(1));
const OptionalId = v.optional(v.nullable(NonEmpty));
const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80));
const MAX_ACTIONS = 20;
export const AUTOMATION_RUNS_PAGE_SIZE = 100;

const Trigger = v.variant("type", [
	v.object({ type: v.literal("item_created") }),
	v.object({
		type: v.literal("state_changed"),
		fromStateId: OptionalId,
		toStateId: OptionalId,
	}),
	v.object({ type: v.literal("assignee_changed") }),
	v.object({ type: v.literal("priority_changed") }),
	v.object({
		type: v.picklist(["label_added", "label_removed"]),
		labelId: OptionalId,
	}),
	v.object({ type: v.literal("comment_added") }),
	v.object({
		type: v.literal("sub_item_state_changed"),
		toStateId: OptionalId,
	}),
	v.object({ type: v.literal("blocker_completed") }),
	...SCHEDULED_TRIGGER_SCHEMAS,
]) satisfies v.GenericSchema<unknown, AutomationTrigger>;

// The same bound as issues.search, which checks it.
const Conditions = v.object({
	query: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200))),
	relations: v.optional(
		v.pipe(
			v.array(
				v.object({
					type: v.picklist([
						"all_sub_items_completed",
						"any_sub_item_started",
						"has_open_blocker",
						"no_open_blocker",
					]),
				}),
			),
			v.maxLength(4),
		),
	),
}) satisfies v.GenericSchema<unknown, AutomationConditions>;

const Action = v.union([
	v.object({ type: v.literal("set_state"), stateId: NonEmpty }),
	v.object({ type: v.literal("set_assignee"), userId: v.nullable(NonEmpty) }),
	v.object({
		type: v.literal("set_priority"),
		priority: v.picklist(DEFAULTS.ISSUE_PRIORITIES),
	}),
	v.object({ type: v.literal("set_due_date"), dueDate: v.nullable(Day) }),
	v.object({
		type: v.literal("set_due_date"),
		inDays: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(3650)),
	}),
	v.object({ type: v.literal("set_cycle"), cycleId: v.nullable(NonEmpty) }),
	v.object({ type: v.literal("set_module"), moduleId: v.nullable(NonEmpty) }),
	v.object({
		type: v.picklist(["add_label", "remove_label"]),
		labelId: NonEmpty,
	}),
	v.object({
		type: v.literal("add_comment"),
		body: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(10_000)),
	}),
	...NOTIFY_ACTION_SCHEMAS,
]) satisfies v.GenericSchema<unknown, AutomationAction>;

// Which items each action changes, beside its own fields.
const TargetedAction = v.intersect([
	Action,
	v.object({ target: v.optional(v.picklist(DEFAULTS.AUTOMATION_TARGETS)) }),
]) satisfies v.GenericSchema<unknown, AutomationRuleAction>;

const Actions = v.pipe(
	v.array(TargetedAction),
	v.minLength(1),
	v.maxLength(MAX_ACTIONS),
);

// Rules change any item in the project, so only its admins manage them.
const requireAdmin = (headers: Headers, projectId: string) =>
	requireProjectPermission(headers, projectId, "space:update");

async function requireRule(headers: Headers, id: string) {
	const row = (await sql`SELECT * FROM automation_rule WHERE id = ${id}`)[0] as
		| tables["automation_rule"]
		| undefined;
	if (!row) throw new ORPCError("NOT_FOUND");
	const { caller, project } = await requireAdmin(headers, row.projectId);
	return { caller, project, row };
}

async function inProject(
	table: "state" | "label" | "cycle" | "module",
	id: string | null | undefined,
	project: tables["project"],
	what: string,
) {
	if (!id) return;
	const [row] = await sql`
		SELECT id FROM ${sql(table)} WHERE id = ${id} AND projectId = ${project.id}
	`;
	if (!row) {
		throw new ORPCError("BAD_REQUEST", {
			message: `The ${what} must belong to the project.`,
		});
	}
}

/**
 * Checks everything a rule names belongs to the project, and that its search
 * parses for the person saving it, whose permissions it will run with.
 */
async function requireValidRule(
	project: tables["project"],
	userId: string,
	rule: {
		trigger: AutomationTrigger;
		conditions: AutomationConditions;
		actions: AutomationAction[];
	},
) {
	const { trigger, conditions, actions } = rule;
	if (trigger.type === "state_changed") {
		await inProject("state", trigger.fromStateId, project, "state it leaves");
		await inProject("state", trigger.toStateId, project, "state it enters");
	}
	if (trigger.type === "sub_item_state_changed") {
		await inProject("state", trigger.toStateId, project, "state it enters");
	}
	if (trigger.type === "label_added" || trigger.type === "label_removed") {
		await inProject("label", trigger.labelId, project, "label");
	}
	for (const action of actions) {
		switch (action.type) {
			case "set_state":
				await inProject("state", action.stateId, project, "state");
				break;
			case "set_cycle":
				await inProject("cycle", action.cycleId, project, "cycle");
				break;
			case "set_module":
				await inProject("module", action.moduleId, project, "module");
				break;
			case "add_label":
			case "remove_label":
				await inProject("label", action.labelId, project, "label");
				break;
			case "set_assignee": {
				if (action.userId === null) break;
				const [member] = await sql`
					SELECT id FROM auth_space_member
					WHERE spaceId = ${project.spaceId} AND userId = ${action.userId}
				`;
				if (!member) {
					throw new ORPCError("BAD_REQUEST", {
						message: "Work items can only be assigned to project members.",
					});
				}
				break;
			}
		}
	}
	await requireValidNotifyActions(project, actions);
	const query = conditions.query?.trim() ?? "";
	if (query !== "") {
		const [workspace] = (await sql`
			SELECT * FROM workspace WHERE id = ${project.workspaceId}
		`) as tables["workspace"][];
		const search = await prepareIssueSearch(
			userId,
			workspace as tables["workspace"],
			{
				query,
				projectId: project.id,
			},
		);
		if (!search) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"The condition doesn't ask for anything. Leave it empty to match every item.",
			});
		}
	}
}

export const findAutomationRules = base
	.input(v.object({ projectId: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { project } = await requireAdmin(context.headers, input.projectId);
		const rows = (await sql`
			SELECT * FROM automation_rule WHERE projectId = ${input.projectId}
			ORDER BY createdAt, id
		`) as tables["automation_rule"][];
		const lastRuns = (await sql`
			SELECT run.* FROM automation_rule r
			JOIN automation_run run ON run.id = (
				SELECT id FROM automation_run WHERE ruleId = r.id
				ORDER BY createdAt DESC, rowid DESC LIMIT 1
			)
			WHERE r.projectId = ${input.projectId}
		`) as tables["automation_run"][];
		const lastRunOf = new Map(lastRuns.map((run) => [run.ruleId, run]));
		return Promise.all(
			rows.map(async (row) => {
				const rule = readRule(row);
				return {
					...rule,
					problems: await ruleProblems(rule, project.spaceId),
					lastRun: lastRunOf.get(rule.id) ?? null,
				};
			}),
		);
	});

export const createAutomationRule = base
	.input(
		v.object({
			projectId: NonEmpty,
			name: Name,
			enabled: v.optional(v.boolean()),
			trigger: Trigger,
			conditions: v.optional(Conditions),
			actions: Actions,
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller, project } = await requireAdmin(
			context.headers,
			input.projectId,
		);
		const conditions = input.conditions ?? {};
		await requireValidRule(project, caller.userId, {
			trigger: input.trigger,
			conditions,
			actions: input.actions,
		});
		const now = Date.now();
		const row: tables["automation_rule"] = {
			id: crypto.randomUUID(),
			projectId: project.id,
			name: input.name,
			enabled: input.enabled === false ? 0 : 1,
			trigger: JSON.stringify(input.trigger),
			conditions: JSON.stringify(conditions),
			actions: JSON.stringify(input.actions),
			createdBy: caller.userId,
			createdAt: now,
			updatedAt: now,
		};
		await sql`INSERT INTO automation_rule ${sql(row)}`;
		return readRule(row);
	});

// Fields left out keep their value. The rule keeps running with its creator's
// permissions, whoever edits it.
export const updateAutomationRule = base
	.input(
		v.object({
			id: NonEmpty,
			name: v.optional(Name),
			trigger: v.optional(Trigger),
			conditions: v.optional(Conditions),
			actions: v.optional(Actions),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller, project, row } = await requireRule(
			context.headers,
			input.id,
		);
		const old = readRule(row);
		const next = {
			trigger: input.trigger ?? old.trigger,
			conditions: input.conditions ?? old.conditions,
			actions: input.actions ?? old.actions,
		};
		await requireValidRule(project, old.createdBy ?? caller.userId, next);
		const updated: tables["automation_rule"] = {
			...row,
			name: input.name ?? row.name,
			trigger: JSON.stringify(next.trigger),
			conditions: JSON.stringify(next.conditions),
			actions: JSON.stringify(next.actions),
			updatedAt: Date.now(),
		};
		await sql`
			UPDATE automation_rule SET ${sql(updated, "name", "trigger", "conditions", "actions", "updatedAt")}
			WHERE id = ${row.id}
		`;
		return readRule(updated);
	});

export const setAutomationRuleEnabled = base
	.input(v.object({ id: NonEmpty, enabled: v.boolean() }))
	.handler(async ({ input, context }) => {
		const { row } = await requireRule(context.headers, input.id);
		const updated = {
			...row,
			enabled: input.enabled ? 1 : 0,
			updatedAt: Date.now(),
		};
		await sql`
			UPDATE automation_rule SET enabled = ${updated.enabled}, updatedAt = ${updated.updatedAt}
			WHERE id = ${row.id}
		`;
		return readRule(updated);
	});

export const deleteAutomationRule = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { row } = await requireRule(context.headers, input.id);
		await sql`DELETE FROM automation_rule WHERE id = ${row.id}`;
		return { id: row.id };
	});

export type AutomationRun = tables["automation_run"] & { ruleName: string };

// The project's run log, newest first, or one rule's with ruleId.
export const findAutomationRuns = base
	.input(
		v.object({
			projectId: NonEmpty,
			ruleId: v.optional(NonEmpty),
			offset: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
		}),
	)
	.handler(async ({ input, context }) => {
		await requireAdmin(context.headers, input.projectId);
		const offset = input.offset ?? 0;
		const byRule = input.ruleId ? sql`AND r.id = ${input.ruleId}` : sql``;
		const rows = (await sql`
			SELECT run.*, r.name AS ruleName
			FROM automation_run run
			JOIN automation_rule r ON r.id = run.ruleId
			WHERE r.projectId = ${input.projectId} ${byRule}
			ORDER BY run.createdAt DESC, run.rowid DESC
			LIMIT ${AUTOMATION_RUNS_PAGE_SIZE + 1} OFFSET ${offset}
		`) as AutomationRun[];
		return {
			items: rows.slice(0, AUTOMATION_RUNS_PAGE_SIZE),
			nextOffset:
				rows.length > AUTOMATION_RUNS_PAGE_SIZE
					? offset + AUTOMATION_RUNS_PAGE_SIZE
					: null,
		};
	});
