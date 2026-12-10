/** A state that asks for sign-off before an item moves on from it. */
export type state_approval_rule = {
	stateId: string;
	/** How many approvals an item needs before it can move on. */
	required: number;
	/** 1 when the project's admins can approve, besides the named approvers. */
	admins: number;
	updatedAt: number;
};

export type state_approver = {
	stateId: string;
	userId: string;
};

export const APPROVAL_DECISIONS = ["approved", "declined"] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export type issue_approval = {
	issueId: string;
	stateId: string;
	userId: string;
	decision: ApprovalDecision;
	/** Why, when declining. */
	comment: string | null;
	createdAt: number;
};
