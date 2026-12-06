import type { IssuePriority } from "./issue";

/**
 * What starts a rule. state_changed can narrow to a state it left or entered,
 * and label_added or label_removed to one label. A scheduled trigger would be
 * another type here.
 */
export type AutomationTrigger =
	| { type: "item_created" }
	| {
			type: "state_changed";
			fromStateId?: string | null;
			toStateId?: string | null;
	  }
	| { type: "assignee_changed" }
	| { type: "priority_changed" }
	| { type: "label_added" | "label_removed"; labelId?: string | null }
	| { type: "comment_added" }
	| AutomationRelationTrigger;

/**
 * Triggers fired on another item than the one that changed: on the parent when
 * one of its sub-items changes state (optionally into one state), and on each
 * item a blocker blocks when the blocker is done (completed or cancelled).
 */
export type AutomationRelationTrigger =
	| { type: "sub_item_state_changed"; toStateId?: string | null }
	| { type: "blocker_completed" };

export type AutomationTriggerType = AutomationTrigger["type"];

/** The item must match this work item search. An empty query matches every item. */
export type AutomationConditions = {
	query?: string;
	relations?: AutomationRelationCondition[];
};

/**
 * Checks on the item's sub-items and blockers, all of which must hold. As on
 * the item's page, a cancelled item counts as done. An item with no sub-items
 * has neither all of them completed nor any started.
 */
export type AutomationRelationCondition = {
	type:
		| "all_sub_items_completed"
		| "any_sub_item_started"
		| "has_open_blocker"
		| "no_open_blocker";
};

/** A due date is a fixed day or a number of days after the day the rule runs. */
export type AutomationAction =
	| { type: "set_state"; stateId: string }
	| { type: "set_assignee"; userId: string | null }
	| { type: "set_priority"; priority: IssuePriority }
	| { type: "set_due_date"; dueDate: string | null }
	| { type: "set_due_date"; inDays: number }
	| { type: "set_cycle"; cycleId: string | null }
	| { type: "set_module"; moduleId: string | null }
	| { type: "add_label" | "remove_label"; labelId: string }
	| { type: "add_comment"; body: string };

export type AutomationActionType = AutomationAction["type"];

/**
 * Which items an action changes: the item the rule ran for (the default), its
 * parent, its sub-items, or the items it blocks. A target in another project is
 * skipped, since a rule only changes its own project's items.
 */
export const AUTOMATION_TARGETS = [
	"item",
	"parent",
	"sub_items",
	"blocked_items",
] as const;
export type AutomationTarget = (typeof AUTOMATION_TARGETS)[number];

/** An action as a rule stores it, with the items it changes. */
export type AutomationRuleAction = AutomationAction & {
	target?: AutomationTarget;
};

export type automation_rule = {
	id: string;
	projectId: string;
	name: string;
	/** 1 while the rule runs, 0 while it's paused. */
	enabled: number;
	/** An AutomationTrigger as JSON. */
	trigger: string;
	/** AutomationConditions as JSON. */
	conditions: string;
	/** AutomationRuleAction[] as JSON, applied in order. */
	actions: string;
	/** Whose permissions the conditions run with; null once their account is gone. */
	createdBy: string | null;
	createdAt: number;
	updatedAt: number;
};

export const AUTOMATION_RUN_OUTCOMES = ["success", "error", "skipped"] as const;
export type AutomationRunOutcome = (typeof AUTOMATION_RUN_OUTCOMES)[number];

export type automation_run = {
	id: string;
	ruleId: string;
	/** The item's key when the rule ran. */
	issueId: string;
	createdAt: number;
	outcome: AutomationRunOutcome;
	/** What went wrong, one line per action that failed. */
	error: string | null;
	/** 1 for a run a person's change started, one more for each rule before it in a chain. */
	depth: number;
	/** What the run left out without failing, one line each, such as a target in another project. */
	note: string | null;
};
