import {
	type AutomationAction,
	type AutomationConditions,
	type AutomationRuleAction,
	type AutomationTrigger,
	type AutomationTriggerType,
	DB,
	type tables,
	Utils,
} from "@smelp/db";
import { type AutomationRef, type DomainEvent, eventBus } from "@smelp/events";
import type { SQL } from "bun";
import { prepareIssueSearch } from "../routes/issues";
import { applyNotifyAction } from "./automation/notify";
import { firedOnRelated, relationConditionsHold } from "./automation/relations";
import { targetsOf } from "./automation/targets";
import { freezeCompleted } from "./cycle-snapshot";
import { displayNameOf } from "./names";
import { watch } from "./watchers";
import { tryLeaveState } from "./workflow-approval";
import { fieldsToEnterRefusal } from "./workflow-required-fields";
import { moveRefusal } from "./workflow-transitions";

const sql = new DB().sqlite;
const utils = new Utils();

/** How many rules a chain can run, the first one a person's change started included. */
export const MAX_AUTOMATION_DEPTH = 5;
/** Runs kept per rule. Older lines drop off the log. */
const RUNS_KEPT = 500;

/** A rule as stored, with its JSON read. */
export type AutomationRule = Omit<
	tables["automation_rule"],
	"enabled" | "trigger" | "conditions" | "actions"
> & {
	enabled: boolean;
	trigger: AutomationTrigger;
	conditions: AutomationConditions;
	actions: AutomationRuleAction[];
};

export const readRule = (row: tables["automation_rule"]): AutomationRule => ({
	...row,
	enabled: row.enabled === 1,
	trigger: JSON.parse(row.trigger),
	conditions: JSON.parse(row.conditions),
	actions: JSON.parse(row.actions),
});

type Ref = {
	table: "state" | "label" | "cycle" | "module" | "webhook" | "member";
	id: string | null | undefined;
	/** What the rule lost, in words, when the row is gone. For a member, it follows their name. */
	missing: string;
	/** Stands in for a member's name once their account is gone. */
	nameless?: string;
};

/** The states, labels, cycles, modules, webhooks and people a rule names. */
function refsOf(rule: AutomationRule): Ref[] {
	const refs: Ref[] = [];
	const { trigger } = rule;
	switch (trigger.type) {
		case "state_changed":
			refs.push(
				{
					table: "state",
					id: trigger.fromStateId,
					missing: "The state it waits for items to leave was deleted.",
				},
				{
					table: "state",
					id: trigger.toStateId,
					missing: "The state it waits for items to enter was deleted.",
				},
			);
			break;
		case "sub_item_state_changed":
			refs.push({
				table: "state",
				id: trigger.toStateId,
				missing: "The state it waits for sub-items to enter was deleted.",
			});
			break;
		case "label_added":
		case "label_removed":
			refs.push({
				table: "label",
				id: trigger.labelId,
				missing: "The label it waits for was deleted.",
			});
			break;
	}
	for (const action of rule.actions) {
		switch (action.type) {
			case "set_state":
				refs.push({
					table: "state",
					id: action.stateId,
					missing: "The state it moves items to was deleted.",
				});
				break;
			case "set_cycle":
				refs.push({
					table: "cycle",
					id: action.cycleId,
					missing: "The cycle it puts items in was deleted.",
				});
				break;
			case "set_module":
				refs.push({
					table: "module",
					id: action.moduleId,
					missing: "The module it puts items in was deleted.",
				});
				break;
			case "add_label":
			case "remove_label":
				refs.push({
					table: "label",
					id: action.labelId,
					missing: `The label it ${action.type === "add_label" ? "adds" : "removes"} was deleted.`,
				});
				break;
			case "set_assignee":
				refs.push({
					table: "member",
					id: action.userId,
					missing: "isn't a project member any more.",
					nameless: "The person it assigns items to",
				});
				break;
			case "notify":
				if (action.to === "user")
					refs.push({
						table: "member",
						id: action.userId,
						missing: "isn't a project member any more.",
						nameless: "The person it notifies",
					});
				break;
			case "send_webhook":
				refs.push({
					table: "webhook",
					id: action.webhookId,
					missing: "The webhook it sends items to was deleted.",
				});
				break;
		}
	}
	return refs;
}

/**
 * What a rule names that is gone: a deleted state, label, cycle, module or
 * webhook, or a person who left the project. A rule with any of these doesn't run.
 */
export async function ruleProblems(
	rule: AutomationRule,
	spaceId: string,
): Promise<string[]> {
	const problems = new Set<string>();
	for (const ref of refsOf(rule)) {
		if (!ref.id) continue;
		if (ref.table === "member") {
			const [member] = await sql`
				SELECT 1 FROM auth_space_member
				WHERE spaceId = ${spaceId} AND userId = ${ref.id}
			`;
			if (!member) {
				const name =
					(await displayNameOf(ref.id)) ?? ref.nameless ?? "Someone it names";
				problems.add(`${name} ${ref.missing}`);
			}
			continue;
		}
		const [row] = await sql`
			SELECT 1 FROM ${sql(ref.table)} WHERE id = ${ref.id} AND projectId = ${rule.projectId}
		`;
		if (!row) problems.add(ref.missing);
	}
	return [...problems];
}

/** An action that couldn't be done, in words for the run log. */
class ActionFailed extends Error {}

/** What an event or a timer can start: the trigger type, the item, and the chain it's part of. */
export type Fired = {
	type: AutomationTriggerType;
	issueId: string;
	projectId: string;
	/** Whether a rule's trigger, beyond its type, fits this event. */
	fits: (trigger: AutomationTrigger) => Promise<boolean>;
	/** Set when an automation rule made the change. */
	chain: AutomationRef | null;
	/** The day relative dates in the conditions count from, when it isn't today. */
	today?: string;
};

const always = async () => true;
const chainOf = (event: DomainEvent) =>
	"automation" in event.payload ? event.payload.automation : null;

function fired(event: DomainEvent): Fired | null {
	const chain = chainOf(event);
	switch (event.type) {
		case "issue.created":
			return {
				type: "item_created",
				issueId: event.entityId,
				projectId: event.payload.projectId,
				fits: always,
				chain,
			};
		case "issue.status_changed": {
			const { oldValue, newValue } = event.payload;
			return {
				type: "state_changed",
				issueId: event.entityId,
				projectId: event.payload.projectId,
				fits: async (trigger) =>
					trigger.type === "state_changed" &&
					(!trigger.fromStateId || trigger.fromStateId === oldValue) &&
					(!trigger.toStateId || trigger.toStateId === newValue),
				chain,
			};
		}
		case "issue.assigned":
			return {
				type: "assignee_changed",
				issueId: event.entityId,
				projectId: event.payload.projectId,
				fits: always,
				chain,
			};
		case "issue.updated":
			if (event.payload.field !== "priority") return null;
			return {
				type: "priority_changed",
				issueId: event.entityId,
				projectId: event.payload.projectId,
				fits: always,
				chain,
			};
		case "issue.label_added":
		case "issue.label_removed": {
			// The event names the label, as it was called then, which is now.
			const name =
				event.type === "issue.label_added"
					? event.payload.newValue
					: event.payload.oldValue;
			const projectId = event.payload.projectId;
			return {
				type:
					event.type === "issue.label_added" ? "label_added" : "label_removed",
				issueId: event.entityId,
				projectId,
				fits: async (trigger) => {
					if (
						trigger.type !== "label_added" &&
						trigger.type !== "label_removed"
					)
						return false;
					if (!trigger.labelId) return true;
					const [label] = (await sql`
						SELECT name FROM label
						WHERE id = ${trigger.labelId} AND projectId = ${projectId}
					`) as Pick<tables["label"], "name">[];
					return label?.name === name;
				},
				chain,
			};
		}
		case "comment.created":
			return {
				type: "comment_added",
				issueId: event.payload.issueId,
				projectId: event.payload.projectId,
				fits: always,
				chain,
			};
		default:
			return null;
	}
}

async function handle(event: DomainEvent) {
	const first = fired(event);
	const starts = [...(first ? [first] : []), ...(await firedOnRelated(event))];
	for (const start of starts) await runRules(start);
}

/** The key the loop guard knows a rule's run for an item by. */
const visitKey = (ruleId: string, issueId: string) => `${ruleId}:${issueId}`;

async function runRules(start: Fired) {
	const rows = (await sql`
		SELECT * FROM automation_rule
		WHERE projectId = ${start.projectId}
			AND enabled = 1
			AND json_extract("trigger", '$.type') = ${start.type}
		ORDER BY createdAt, id
	`) as tables["automation_rule"][];
	const depth = (start.chain?.depth ?? 0) + 1;
	for (const rule of rows.map(readRule)) {
		// A rule never runs for the same item twice in a chain, however long the
		// way round. It can run for another item, such as the parent's parent.
		if (start.chain?.visited.includes(visitKey(rule.id, start.issueId)))
			continue;
		if (!(await start.fits(rule.trigger))) continue;
		if (depth > MAX_AUTOMATION_DEPTH) {
			await recordRun(
				rule.id,
				start.issueId,
				depth,
				"skipped",
				`Stopped: a chain of rules runs at most ${MAX_AUTOMATION_DEPTH} rules deep.`,
			);
			continue;
		}
		await runRule(rule, start, depth);
	}
}

type Item = tables["issue"] & {
	spaceId: string;
	archivedAt: number | null;
};

async function loadItem(issueId: string) {
	const [item] = (await sql`
		SELECT issue.*, project.spaceId, project.archivedAt
		FROM issue JOIN project ON project.id = issue.projectId
		WHERE issue.id = ${issueId} AND issue.deletedAt IS NULL
	`) as Item[];
	return item;
}

export async function runRule(
	rule: AutomationRule,
	start: Fired,
	depth: number,
) {
	const item = await loadItem(start.issueId);
	// Gone, moved away or read-only since: nothing to do.
	if (!item || item.projectId !== rule.projectId || item.archivedAt !== null)
		return;

	const holds = await conditionsHold(rule, item, start.today);
	if (holds === false) return;
	if (typeof holds === "string") {
		await recordRun(rule.id, item.id, depth, "error", holds);
		return;
	}
	const problems = await ruleProblems(rule, item.spaceId);
	if (problems.length > 0) {
		await recordRun(
			rule.id,
			item.id,
			depth,
			"skipped",
			`Not run, the rule is broken: ${problems.join(" ")}`,
		);
		return;
	}

	const automation: AutomationRef = {
		ruleId: rule.id,
		ruleName: rule.name,
		depth,
		ruleIds: [...(start.chain?.ruleIds ?? []), rule.id],
		visited: [
			...(start.chain?.visited ?? []),
			visitKey(rule.id, start.issueId),
		],
	};
	const errors: string[] = [];
	const notes = new Set<string>();
	for (const action of rule.actions) {
		const targets = await targetsOf(action.target, item, rule.projectId);
		if (targets.note) notes.add(targets.note);
		for (const id of targets.ids) {
			try {
				await apply(action, id, automation);
			} catch (error) {
				if (!(error instanceof ActionFailed)) {
					utils.logger.error(`Automation rule ${rule.id} failed`, error);
				}
				const message = error instanceof Error ? error.message : String(error);
				errors.push(id === item.id ? message : `${id}: ${message}`);
			}
		}
	}
	await recordRun(
		rule.id,
		item.id,
		depth,
		errors.length === 0 ? "success" : "error",
		errors.length === 0 ? null : errors.join("\n"),
		notes.size === 0 ? null : [...notes].join("\n"),
	);
}

/**
 * Whether the item matches the rule's search, as its creator would search, so a
 * rule never sees more than the person who wrote it. A string says why it
 * couldn't be checked.
 */
async function conditionsHold(
	rule: AutomationRule,
	item: Item,
	today?: string,
): Promise<boolean | string> {
	if (
		!(await relationConditionsHold(
			rule.conditions.relations,
			item.id,
			rule.createdBy,
		))
	)
		return false;
	const query = rule.conditions.query?.trim() ?? "";
	if (query === "") return true;
	const [workspace] = (await sql`
		SELECT * FROM workspace WHERE id = ${item.workspaceId}
	`) as tables["workspace"][];
	if (!workspace) return false;
	let search: Awaited<ReturnType<typeof prepareIssueSearch>>;
	try {
		search = await prepareIssueSearch(rule.createdBy, workspace, {
			query,
			projectId: item.projectId,
			today,
		});
	} catch (error) {
		return `The conditions can't be checked: ${error instanceof Error ? error.message : error}`;
	}
	if (!search) return true;
	const [row] = (await sql`
		SELECT
			COUNT(*) AS readable,
			MAX(CASE WHEN ${search.matches} THEN 1 ELSE 0 END) AS matched
		FROM issue
		JOIN project ON project.id = issue.projectId
		JOIN state ON state.id = issue.state
		${search.join}
		WHERE issue.id = ${item.id}
			AND issue.deletedAt IS NULL
			AND ${search.readable}
	`) as { readable: number; matched: number | null }[];
	if (!row || row.readable === 0) {
		return "The conditions can't be checked: the person who made the rule can no longer read this project.";
	}
	return row.matched === 1;
}

async function recordRun(
	ruleId: string,
	issueId: string,
	depth: number,
	outcome: tables["automation_run"]["outcome"],
	error: string | null,
	note: string | null = null,
) {
	const run: tables["automation_run"] = {
		id: crypto.randomUUID(),
		ruleId,
		issueId,
		createdAt: Date.now(),
		outcome,
		error,
		depth,
		note,
	};
	await sql`INSERT INTO automation_run ${sql(run)}`;
	await sql`
		DELETE FROM automation_run
		WHERE ruleId = ${ruleId} AND id NOT IN (
			SELECT id FROM automation_run WHERE ruleId = ${ruleId}
			ORDER BY createdAt DESC, rowid DESC LIMIT ${RUNS_KEPT}
		)
	`;
}

const addDays = (days: number) =>
	new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

type Column =
	| "state"
	| "assignee"
	| "priority"
	| "dueDate"
	| "cycleId"
	| "moduleId";

/**
 * Writes one column of the item, the way the GitHub rules move items: under the
 * write lock, with no person as the one who changed it. check says why the new
 * value can't be used, or nothing when it can. Returns the item before and
 * after, or null when the value was already set.
 */
async function writeColumn(
	issueId: string,
	column: Column,
	value: string | null,
	check: (tx: SQL, item: Item) => Promise<string | null>,
) {
	return sql.begin("IMMEDIATE", async (tx) => {
		const [item] = (await tx`
			SELECT issue.*, project.spaceId, project.archivedAt
			FROM issue JOIN project ON project.id = issue.projectId
			WHERE issue.id = ${issueId} AND issue.deletedAt IS NULL
		`) as Item[];
		if (!item) throw new ActionFailed("The work item is gone.");
		if (item[column] === value) return null;
		const refused = await check(tx, item);
		if (refused) throw new ActionFailed(refused);
		if (column === "state" || column === "cycleId") {
			await freezeCompleted(tx, [item.cycleId]);
		}
		await tx`
			UPDATE issue SET ${tx({ [column]: value, updatedAt: Date.now(), updatedBy: null })}
			WHERE id = ${issueId}
		`;
		const [after] =
			(await tx`SELECT * FROM issue WHERE id = ${issueId}`) as tables["issue"][];
		return { before: item, after: after as tables["issue"] };
	});
}

async function nameIn(
	tx: SQL,
	table: "state" | "cycle" | "module",
	id: string | null,
	projectId?: string,
) {
	if (id === null) return null;
	const rows = (await (projectId === undefined
		? tx`SELECT name FROM ${tx(table)} WHERE id = ${id}`
		: tx`SELECT name FROM ${tx(table)} WHERE id = ${id} AND projectId = ${projectId}`)) as {
		name: string;
	}[];
	return rows[0]?.name ?? null;
}

async function apply(
	action: AutomationAction,
	issueId: string,
	automation: AutomationRef,
) {
	const emit = (
		after: tables["issue"],
		build: (base: {
			entityId: string;
			workspaceId: string;
			actorId: null;
			ref: { projectId: string; title: string; automation: AutomationRef };
		}) => DomainEvent,
	) =>
		eventBus.emit(
			build({
				entityId: after.id,
				workspaceId: after.workspaceId,
				actorId: null,
				ref: { projectId: after.projectId, title: after.title, automation },
			}),
		);

	switch (action.type) {
		case "set_state": {
			let names = { old: null as string | null, new: null as string | null };
			const done = await writeColumn(
				issueId,
				"state",
				action.stateId,
				async (tx, item) => {
					names = {
						old: await nameIn(tx, "state", item.state),
						new: await nameIn(tx, "state", action.stateId, item.projectId),
					};
					if (names.new === null) {
						return "The state this rule moves items to was deleted.";
					}
					return (
						(await moveRefusal(tx, item.projectId, item.state, action.stateId))
							?.message ??
						(await fieldsToEnterRefusal(tx, action.stateId, item)) ??
						(await tryLeaveState(tx, item, action.stateId))
					);
				},
			);
			if (!done) return;
			emit(done.after, ({ ref, ...event }) => ({
				...event,
				type: "issue.status_changed",
				payload: {
					...ref,
					field: "status",
					oldValue: done.before.state,
					newValue: done.after.state,
					oldName: names.old,
					newName: names.new,
				},
			}));
			return;
		}
		case "set_assignee": {
			const done = await writeColumn(
				issueId,
				"assignee",
				action.userId,
				async (tx, item) => {
					if (action.userId === null) return null;
					const [member] = await tx`
					SELECT id FROM auth_space_member
					WHERE spaceId = ${item.spaceId} AND userId = ${action.userId}
				`;
					if (member) return null;
					const name =
						(await displayNameOf(action.userId)) ??
						"The person this rule assigns";
					return `${name} isn't a member of the project any more, so the item can't be assigned to them.`;
				},
			);
			if (!done) return;
			await watch(done.after.id, [done.after.assignee]);
			const oldName = await displayNameOf(done.before.assignee);
			const newName = await displayNameOf(done.after.assignee);
			emit(done.after, ({ ref, ...event }) => ({
				...event,
				type: "issue.assigned",
				payload: {
					...ref,
					field: "assignee",
					oldValue: done.before.assignee,
					newValue: done.after.assignee,
					oldName,
					newName,
				},
			}));
			return;
		}
		case "set_priority": {
			const done = await writeColumn(
				issueId,
				"priority",
				action.priority,
				async () => null,
			);
			if (!done) return;
			emit(done.after, ({ ref, ...event }) => ({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "priority",
					oldValue: done.before.priority,
					newValue: done.after.priority,
				},
			}));
			return;
		}
		case "set_due_date": {
			const day = "inDays" in action ? addDays(action.inDays) : action.dueDate;
			const done = await writeColumn(issueId, "dueDate", day, async () => null);
			if (!done) return;
			emit(done.after, ({ ref, ...event }) => ({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "dueDate",
					oldValue: done.before.dueDate,
					newValue: done.after.dueDate,
				},
			}));
			return;
		}
		case "set_cycle": {
			let names = { old: null as string | null, new: null as string | null };
			const done = await writeColumn(
				issueId,
				"cycleId",
				action.cycleId,
				async (tx, item) => {
					names = {
						old: await nameIn(tx, "cycle", item.cycleId),
						new: await nameIn(tx, "cycle", action.cycleId, item.projectId),
					};
					return action.cycleId !== null && names.new === null
						? "The cycle this rule puts items in was deleted."
						: null;
				},
			);
			if (!done) return;
			emit(done.after, ({ ref, ...event }) => ({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "cycle",
					oldValue: names.old,
					newValue: names.new,
					oldCycleId: done.before.cycleId,
					newCycleId: done.after.cycleId,
				},
			}));
			return;
		}
		case "set_module": {
			let names = { old: null as string | null, new: null as string | null };
			const done = await writeColumn(
				issueId,
				"moduleId",
				action.moduleId,
				async (tx, item) => {
					names = {
						old: await nameIn(tx, "module", item.moduleId),
						new: await nameIn(tx, "module", action.moduleId, item.projectId),
					};
					return action.moduleId !== null && names.new === null
						? "The module this rule puts items in was deleted."
						: null;
				},
			);
			if (!done) return;
			emit(done.after, ({ ref, ...event }) => ({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "module",
					oldValue: names.old,
					newValue: names.new,
				},
			}));
			return;
		}
		case "add_label":
		case "remove_label": {
			const adding = action.type === "add_label";
			const done = await sql.begin("IMMEDIATE", async (tx) => {
				const [item] = (await tx`
					SELECT * FROM issue WHERE id = ${issueId} AND deletedAt IS NULL
				`) as tables["issue"][];
				if (!item) throw new ActionFailed("The work item is gone.");
				const [label] = (await tx`
					SELECT name FROM label WHERE id = ${action.labelId} AND projectId = ${item.projectId}
				`) as Pick<tables["label"], "name">[];
				if (!label) {
					throw new ActionFailed(
						`The label this rule ${adding ? "adds" : "removes"} was deleted.`,
					);
				}
				const [has] = await tx`
					SELECT 1 FROM issue_label WHERE issueId = ${issueId} AND labelId = ${action.labelId}
				`;
				if (adding === Boolean(has)) return null;
				if (adding) {
					await tx`INSERT INTO issue_label ${tx({ issueId, labelId: action.labelId })}`;
				} else {
					await tx`DELETE FROM issue_label WHERE issueId = ${issueId} AND labelId = ${action.labelId}`;
				}
				await tx`UPDATE issue SET updatedAt = ${Date.now()}, updatedBy = NULL WHERE id = ${issueId}`;
				return { item, name: label.name };
			});
			if (!done) return;
			emit(done.item, ({ ref, ...event }) => ({
				...event,
				type: adding ? "issue.label_added" : "issue.label_removed",
				payload: {
					...ref,
					field: "label",
					oldValue: adding ? null : done.name,
					newValue: adding ? done.name : null,
				},
			}));
			return;
		}
		case "add_comment": {
			const item = await loadItem(issueId);
			if (!item) throw new ActionFailed("The work item is gone.");
			const comment: tables["comment"] = {
				id: crypto.randomUUID(),
				issueId,
				authorId: null,
				body: action.body,
				createdAt: Date.now(),
				editedAt: null,
				replyToId: null,
				automationRuleName: automation.ruleName,
			};
			await sql`INSERT INTO comment ${sql(comment)}`;
			eventBus.emit({
				type: "comment.created",
				entityId: comment.id,
				workspaceId: item.workspaceId,
				actorId: null,
				payload: {
					issueId,
					projectId: item.projectId,
					title: item.title,
					automation,
				},
			});
			return;
		}
		case "notify":
		case "send_webhook": {
			const refused = await applyNotifyAction(action, issueId, automation);
			if (refused) throw new ActionFailed(refused);
			return;
		}
	}
}

eventBus.onAny(handle);
