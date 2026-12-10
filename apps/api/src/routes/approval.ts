import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import * as v from "valibot";
import {
	requireIssueRead,
	requireProjectPermission,
	requireUser,
} from "../lib/access";
import {
	type ApprovalRule,
	approvalRuleOf,
	approvalRulesOf,
	approverIdsOf,
	blockedReason,
	tallyOf,
} from "../lib/workflow-approval";
import { base } from "../orpc";

const sql = new DB().sqlite;

const NonEmpty = v.pipe(v.string(), v.minLength(1));
const Comment = v.pipe(v.string(), v.trim(), v.maxLength(1000));

/** A project's approval rules, one per state that asks for sign-off. */
export const findApprovalRules = base
	.input(v.object({ projectId: NonEmpty }))
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:read",
			{ public: true },
		);
		return approvalRulesOf(input.projectId);
	});

/**
 * Sets a state's approval rule, or with required null removes it. The named
 * approvers replace the old list. Items already in the state keep the decisions
 * they have.
 */
export const setApprovalRule = base
	.input(
		v.object({
			stateId: NonEmpty,
			required: v.nullable(
				v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(20)),
			),
			admins: v.optional(v.boolean(), false),
			approverIds: v.optional(v.pipe(v.array(NonEmpty), v.maxLength(50)), []),
		}),
	)
	.handler(async ({ input, context }) => {
		await requireUser(context.headers);
		const state = (
			await sql`SELECT * FROM state WHERE id = ${input.stateId}`
		)[0] as tables["state"] | undefined;
		if (!state) throw new ORPCError("NOT_FOUND");
		const { project } = await requireProjectPermission(
			context.headers,
			state.projectId,
			"space:update",
		);

		if (input.required === null) {
			await sql`DELETE FROM state_approval_rule WHERE stateId = ${state.id}`;
			return null;
		}
		const required = input.required;

		const approverIds = [...new Set(input.approverIds)];
		if (approverIds.length === 0 && !input.admins) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Name at least one approver, or let project admins approve",
			});
		}
		if (approverIds.length > 0) {
			const members = await sql`
				SELECT userId FROM auth_space_member
				WHERE spaceId = ${project.spaceId}
					AND role IN ('member', 'admin')
					AND userId IN ${sql(approverIds)}
			`;
			if (members.length !== approverIds.length) {
				throw new ORPCError("BAD_REQUEST", {
					message: "Approvers must be project members who can edit work items",
				});
			}
		}

		await sql.begin("IMMEDIATE", async (tx) => {
			await tx`
				INSERT INTO state_approval_rule (stateId, required, admins, updatedAt)
				VALUES (${state.id}, ${required}, ${input.admins ? 1 : 0}, ${Date.now()})
				ON CONFLICT (stateId) DO UPDATE SET
					required = excluded.required,
					admins = excluded.admins,
					updatedAt = excluded.updatedAt
			`;
			await tx`DELETE FROM state_approver WHERE stateId = ${state.id}`;
			if (approverIds.length > 0) {
				await tx`INSERT INTO state_approver ${tx(
					approverIds.map((userId) => ({ stateId: state.id, userId })),
				)}`;
			}
		});
		return approvalRuleOf(state.id);
	});

async function approvalsOf(
	issue: tables["issue"],
	rule: ApprovalRule,
	spaceId: string,
	viewerId: string | null,
) {
	const state = (
		await sql`SELECT name FROM state WHERE id = ${issue.state}`
	)[0] as Pick<tables["state"], "name">;
	const approverIds = await approverIdsOf(rule, spaceId);
	const decisions = (await sql`
		SELECT userId, decision, comment, createdAt FROM issue_approval
		WHERE issueId = ${issue.id} AND stateId = ${issue.state}
	`) as Pick<
		tables["issue_approval"],
		"userId" | "decision" | "comment" | "createdAt"
	>[];
	// Someone who decided and is no longer an approver still shows, since their
	// decision still counts.
	const ids = [...new Set([...approverIds, ...decisions.map((d) => d.userId)])];
	const users = (
		ids.length > 0
			? await sql`SELECT id, displayName FROM auth_user WHERE id IN ${sql(ids)}`
			: []
	) as Pick<tables["auth_user"], "id" | "displayName">[];
	const tally = await tallyOf(sql, issue.id, issue.state);
	return {
		stateId: issue.state,
		stateName: state.name,
		required: rule.required,
		admins: rule.admins,
		approved: tally.approved,
		declined: tally.declined,
		blockedReason: blockedReason(issue.id, state.name, rule, tally),
		canDecide: viewerId !== null && approverIds.includes(viewerId),
		approvers: ids.map((userId) => {
			const decision = decisions.find((d) => d.userId === userId);
			return {
				userId,
				displayName:
					users.find((user) => user.id === userId)?.displayName ?? null,
				decision: decision?.decision ?? null,
				comment: decision?.comment ?? null,
				decidedAt: decision?.createdAt ?? null,
			};
		}),
	};
}

/** The sign-off an item's state asks for, or null when it asks for none. */
export const findIssueApprovals = base
	.input(v.object({ issueId: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { issue, project, viewer } = await requireIssueRead(
			context.headers,
			input.issueId,
		);
		const rule = await approvalRuleOf(issue.state);
		if (!rule) return null;
		return approvalsOf(
			issue,
			rule,
			project.spaceId,
			viewer.kind === "user" ? viewer.userId : null,
		);
	});

/**
 * An approver approves or declines an item in its current state. Deciding again
 * replaces their earlier decision. Declining needs a comment.
 */
export const decideIssueApproval = base
	.input(
		v.object({
			issueId: NonEmpty,
			decision: v.picklist(["approved", "declined"]),
			comment: v.optional(Comment),
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		const found = (
			await sql`SELECT projectId FROM issue WHERE id = ${input.issueId} AND deletedAt IS NULL`
		)[0] as Pick<tables["issue"], "projectId"> | undefined;
		if (!found) throw new ORPCError("NOT_FOUND");
		const { project } = await requireProjectPermission(
			context.headers,
			found.projectId,
			"content:write",
		);
		const comment = input.comment ? input.comment : null;
		if (input.decision === "declined" && !comment) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Say why you decline it",
			});
		}

		const result = await sql.begin("IMMEDIATE", async (tx) => {
			const issue = (
				(await tx`SELECT * FROM issue WHERE id = ${input.issueId} AND deletedAt IS NULL`) as tables["issue"][]
			)[0];
			if (!issue) throw new ORPCError("NOT_FOUND");
			const rule = await approvalRuleOf(issue.state, tx);
			if (!rule) {
				throw new ORPCError("BAD_REQUEST", {
					message: "This work item's state doesn't ask for approval",
				});
			}
			const approverIds = await approverIdsOf(rule, project.spaceId, tx);
			if (!approverIds.includes(caller.userId)) {
				throw new ORPCError("FORBIDDEN", {
					message: "You aren't an approver for this state",
				});
			}
			const row: tables["issue_approval"] = {
				issueId: issue.id,
				stateId: issue.state,
				userId: caller.userId,
				decision: input.decision,
				comment,
				createdAt: Date.now(),
			};
			await tx`
				INSERT INTO issue_approval ${tx(row)}
				ON CONFLICT (issueId, stateId, userId) DO UPDATE SET
					decision = excluded.decision,
					comment = excluded.comment,
					createdAt = excluded.createdAt
			`;
			const state = (
				(await tx`SELECT name FROM state WHERE id = ${issue.state}`) as Pick<
					tables["state"],
					"name"
				>[]
			)[0];
			return { issue, rule, stateName: state?.name ?? null };
		});

		const { issue, rule, stateName } = result;
		eventBus.emit({
			type: "issue.approval_decided",
			workspaceId: issue.workspaceId,
			actorId: caller.userId,
			entityId: issue.id,
			payload: {
				projectId: issue.projectId,
				title: issue.title,
				field: "approval",
				oldValue: null,
				newValue: input.decision,
				stateId: issue.state,
				newName: stateName,
				comment,
			},
		});
		return approvalsOf(issue, rule, project.spaceId, caller.userId);
	});
