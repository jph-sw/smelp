import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
	type IssueApprovals as Approvals,
	decideApproval,
	issueApprovalsQueryOptions,
} from "#/lib/data/approval";
import { toastError } from "#/lib/errors";
import { cn } from "#/lib/utils";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

const DECISION_LABELS = {
	approved: "Approved",
	declined: "Declined",
} as const;

function DeclineForm({
	isPending,
	onDecline,
	onCancel,
}: {
	isPending: boolean;
	onDecline: (comment: string) => void;
	onCancel: () => void;
}) {
	const [comment, setComment] = useState("");
	return (
		<form
			className="space-y-2"
			onSubmit={(event) => {
				event.preventDefault();
				if (comment.trim() && !isPending) onDecline(comment.trim());
			}}
		>
			<Textarea
				aria-label="Why do you decline it?"
				placeholder="Why do you decline it?"
				maxLength={1000}
				rows={2}
				autoFocus
				required
				className="rounded-md border px-2 py-1.5 text-sm"
				value={comment}
				onValueChange={(value) => setComment(value)}
				onKeyDown={(event) => event.key === "Escape" && onCancel()}
			/>
			<div className="flex gap-2">
				<Button
					type="submit"
					size="sm"
					variant="destructive"
					disabled={!comment.trim() || isPending}
				>
					Decline
				</Button>
				<Button type="button" size="sm" variant="ghost" onClick={onCancel}>
					Cancel
				</Button>
			</div>
		</form>
	);
}

function Summary({ approvals }: { approvals: Approvals }) {
	if (approvals.declined > 0) {
		return <span className="text-destructive">Declined</span>;
	}
	if (approvals.approved >= approvals.required) {
		return <span className="text-green-600 dark:text-green-500">Approved</span>;
	}
	return (
		<span>
			{approvals.approved} of {approvals.required} approvals
		</span>
	);
}

/**
 * The sign-off the item's state asks for: who has to approve, what they
 * decided, and Approve / Decline for an approver. Shows nothing when the state
 * asks for none.
 */
export function IssueApprovals({
	issueId,
	stateId,
	userId,
}: {
	issueId: string;
	stateId: string;
	userId: string | undefined;
}) {
	const queryClient = useQueryClient();
	const options = issueApprovalsQueryOptions({ issueId, stateId });
	const { data: approvals } = useQuery(options);
	const [declining, setDeclining] = useState(false);

	const { mutate: decide, isPending } = useMutation({
		mutationFn: decideApproval,
		onSuccess: (next) => {
			setDeclining(false);
			queryClient.setQueryData(options.queryKey, next);
		},
		onError: (e) => toastError(e, "Couldn't save your decision."),
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: options.queryKey }),
				queryClient.invalidateQueries({ queryKey: ["activity", issueId] }),
			]),
	});

	if (!approvals) return null;
	const mine = approvals.approvers.find((a) => a.userId === userId);

	return (
		<section
			aria-label="Approvals"
			className="space-y-2 rounded-lg border px-3 py-2.5"
		>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h2 className="text-sm font-semibold">Approvals</h2>
				<span className="text-xs text-muted-foreground">
					<Summary approvals={approvals} />
				</span>
			</div>
			<p className="text-xs text-muted-foreground">
				{approvals.stateName} needs {approvals.required}{" "}
				{approvals.required === 1 ? "approval" : "approvals"} before this can
				move on
				{approvals.admins
					? ", from the approvers below or a project admin"
					: ""}
				.
			</p>
			<ul className="space-y-1">
				{approvals.approvers.map((approver) => (
					<li
						key={approver.userId}
						className="flex flex-wrap items-baseline gap-x-2 text-sm"
					>
						<span className="font-medium">
							{approver.displayName ?? "A former member"}
						</span>
						<span
							className={cn(
								"text-xs",
								approver.decision === "approved" &&
									"text-green-600 dark:text-green-500",
								approver.decision === "declined" && "text-destructive",
								approver.decision === null && "text-muted-foreground",
							)}
						>
							{approver.decision
								? DECISION_LABELS[approver.decision]
								: "Waiting"}
						</span>
						{approver.comment && (
							<span className="w-full text-xs text-muted-foreground [overflow-wrap:anywhere]">
								"{approver.comment}"
							</span>
						)}
					</li>
				))}
				{approvals.approvers.length === 0 && (
					<li className="text-sm text-muted-foreground">
						Nobody can approve this yet. A project admin sets approvers in
						project settings → States.
					</li>
				)}
			</ul>
			{approvals.canDecide &&
				(declining ? (
					<DeclineForm
						isPending={isPending}
						onDecline={(comment) =>
							decide({ issueId, decision: "declined", comment })
						}
						onCancel={() => setDeclining(false)}
					/>
				) : (
					<div className="flex gap-2">
						<Button
							size="sm"
							disabled={isPending || mine?.decision === "approved"}
							onClick={() => decide({ issueId, decision: "approved" })}
						>
							Approve
						</Button>
						<Button
							size="sm"
							variant="outline"
							disabled={isPending}
							onClick={() => setDeclining(true)}
						>
							Decline
						</Button>
					</div>
				))}
		</section>
	);
}
