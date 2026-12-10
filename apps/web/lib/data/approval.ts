import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

export type ApprovalRule = Awaited<
	ReturnType<typeof orpc.approvals.rules>
>[number];

export type IssueApprovals = NonNullable<
	Awaited<ReturnType<typeof orpc.approvals.find>>
>;

export const approvalRulesQueryOptions = ({
	projectId,
}: {
	projectId: string;
}) =>
	queryOptions({
		queryKey: ["approval-rules", projectId],
		queryFn: () => orpc.approvals.rules({ projectId }),
	});

// Keyed by the item's state too, so a move refetches what the new state asks for.
export const issueApprovalsQueryOptions = ({
	issueId,
	stateId,
}: {
	issueId: string;
	stateId: string;
}) =>
	queryOptions({
		queryKey: ["approvals", issueId, stateId],
		queryFn: () => orpc.approvals.find({ issueId }),
	});

export const setApprovalRule = (
	input: Parameters<typeof orpc.approvals.setRule>[0],
) => orpc.approvals.setRule(input);

export const decideApproval = (
	input: Parameters<typeof orpc.approvals.decide>[0],
) => orpc.approvals.decide(input);
