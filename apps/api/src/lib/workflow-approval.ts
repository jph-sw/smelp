import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import type { SQL } from "bun";

/*
  Sign-off before an item leaves a state. A state can have an approval rule: who
  may approve (named people, and/or the project's admins) and how many approvals
  it takes. An item in such a state can't move forward until it has that many
  approvals and no decline.

  Forward and back follow the project's state order, the one set in project
  settings → States and shown as the board's columns: a state further right is
  forward. Moving back is always allowed. Leaving the state either way clears its
  decisions, so an item that comes back asks again; the timeline keeps them.
*/

const sql = new DB().sqlite;

export type ApprovalRule = {
	stateId: string;
	required: number;
	admins: boolean;
	/** The people the rule names, whether or not they are still members. */
	approverIds: string[];
};

type RuleRow = tables["state_approval_rule"] & { approverIds: string | null };

const toRule = (row: RuleRow): ApprovalRule => ({
	stateId: row.stateId,
	required: row.required,
	admins: row.admins === 1,
	approverIds: row.approverIds ? row.approverIds.split(",") : [],
});

export async function approvalRuleOf(
	stateId: string,
	db: SQL = sql,
): Promise<ApprovalRule | null> {
	const row = (
		(await db`
			SELECT r.*, (
				SELECT group_concat(userId) FROM state_approver a WHERE a.stateId = r.stateId
			) AS approverIds
			FROM state_approval_rule r WHERE r.stateId = ${stateId}
		`) as RuleRow[]
	)[0];
	return row ? toRule(row) : null;
}

export async function approvalRulesOf(
	projectId: string,
): Promise<ApprovalRule[]> {
	const rows = (await sql`
		SELECT r.*, (
			SELECT group_concat(userId) FROM state_approver a WHERE a.stateId = r.stateId
		) AS approverIds
		FROM state_approval_rule r
		JOIN state ON state.id = r.stateId
		WHERE state.projectId = ${projectId}
	`) as RuleRow[];
	return rows.map(toRule);
}

/**
 * Who can approve under a rule now: the named people and, if the rule says so,
 * the project's admins, as long as they are members who can edit items.
 */
export async function approverIdsOf(
	rule: ApprovalRule,
	spaceId: string,
	db: SQL = sql,
): Promise<string[]> {
	const named = rule.approverIds.length > 0 ? rule.approverIds : [""];
	const rows = (await db`
		SELECT userId FROM auth_space_member
		WHERE spaceId = ${spaceId}
			AND role IN ('member', 'admin')
			AND (userId IN ${db(named)} OR (${rule.admins ? 1 : 0} = 1 AND role = 'admin'))
		ORDER BY createdAt
	`) as Pick<tables["auth_space_member"], "userId">[];
	return rows.map((row) => row.userId);
}

/** The state ids of a project in board order, left to right. */
async function stateOrder(db: SQL, projectId: string) {
	const rows = (await db`
		SELECT id FROM state WHERE projectId = ${projectId} ORDER BY position, rowid
	`) as Pick<tables["state"], "id">[];
	return rows.map((row) => row.id);
}

/** Whether moving from one state to another goes back on the board. */
export async function isMoveBack(
	db: SQL,
	projectId: string,
	fromStateId: string,
	toStateId: string,
) {
	const order = await stateOrder(db, projectId);
	return order.indexOf(toStateId) < order.indexOf(fromStateId);
}

export type ApprovalTally = { approved: number; declined: number };

export async function tallyOf(
	db: SQL,
	issueId: string,
	stateId: string,
): Promise<ApprovalTally> {
	const row = (
		(await db`
			SELECT
				COALESCE(SUM(decision = 'approved'), 0) AS approved,
				COALESCE(SUM(decision = 'declined'), 0) AS declined
			FROM issue_approval WHERE issueId = ${issueId} AND stateId = ${stateId}
		`) as ApprovalTally[]
	)[0];
	return row ?? { approved: 0, declined: 0 };
}

/** Why an item with this tally can't move on yet, or null when it can. */
export function blockedReason(
	itemId: string,
	stateName: string,
	rule: ApprovalRule,
	tally: ApprovalTally,
) {
	if (tally.declined > 0) {
		return `${itemId} was declined in ${stateName}. It can move on once the approver who declined approves it, or move back to an earlier state.`;
	}
	const missing = rule.required - tally.approved;
	if (missing <= 0) return null;
	return `${itemId} needs ${missing} more ${missing === 1 ? "approval" : "approvals"} in ${stateName} before it can move on.`;
}

/**
 * Checks, inside the write's transaction, that an item may leave its state for
 * another, and clears the state's decisions when it may. Call it for every state
 * change; it does nothing when the state doesn't change.
 */
export async function leaveState(
	db: SQL,
	item: Pick<tables["issue"], "id" | "projectId" | "state">,
	toStateId: string,
) {
	const reason = await tryLeaveState(db, item, toStateId);
	if (reason) throw new ORPCError("PRECONDITION_FAILED", { message: reason });
}

/**
 * leaveState for the moves nobody makes by hand, automation rules and forge
 * rules: instead of throwing, it says why the item can't leave its state, so
 * the caller can skip the move and log it. Returns null, having cleared the
 * state's decisions, when the item may leave.
 */
export async function tryLeaveState(
	db: SQL,
	item: Pick<tables["issue"], "id" | "projectId" | "state">,
	toStateId: string,
): Promise<string | null> {
	if (item.state === toStateId) return null;
	const rule = await approvalRuleOf(item.state, db);
	if (rule && !(await isMoveBack(db, item.projectId, item.state, toStateId))) {
		const reason = await approvalBlock(db, item, rule);
		if (reason) return reason;
	}
	await db`
		DELETE FROM issue_approval WHERE issueId = ${item.id} AND stateId = ${item.state}
	`;
	return null;
}

async function approvalBlock(
	db: SQL,
	item: Pick<tables["issue"], "id" | "state">,
	rule: ApprovalRule,
) {
	const state = (
		(await db`SELECT name FROM state WHERE id = ${item.state}`) as Pick<
			tables["state"],
			"name"
		>[]
	)[0];
	return blockedReason(
		item.id,
		state?.name ?? "this state",
		rule,
		await tallyOf(db, item.id, item.state),
	);
}

/**
 * A search condition for items waiting on the user's approval: in a state that
 * needs it, where they can approve, and they haven't decided yet.
 */
export const awaitingApprovalOf = (userId: string | null) =>
	sql`EXISTS (
		SELECT 1 FROM state_approval_rule r
		JOIN project p ON p.id = issue.projectId
		JOIN auth_space_member m
			ON m.spaceId = p.spaceId AND m.userId = ${userId}
			AND m.role IN ('member', 'admin')
		WHERE r.stateId = issue.state
			AND (
				EXISTS (
					SELECT 1 FROM state_approver a
					WHERE a.stateId = r.stateId AND a.userId = ${userId}
				)
				OR (r.admins = 1 AND m.role = 'admin')
			)
			AND NOT EXISTS (
				SELECT 1 FROM issue_approval d
				WHERE d.issueId = issue.id AND d.stateId = issue.state AND d.userId = ${userId}
			)
	)`;
