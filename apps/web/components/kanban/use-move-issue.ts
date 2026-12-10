import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { mergeCustomFieldValues } from "#/lib/data/custom-field";
import {
	invalidateItemPages,
	invalidateProjectRollups,
	issuesQueryOptions,
	updateIssue,
} from "#/lib/data/issue";
import { toastError } from "#/lib/errors";
import { type Patch, revertPatchIn } from "#/lib/optimistic";
import { byRank, moveProvisionally, type Placement } from "#/lib/rank";
import { useRequiredFieldsGate } from "../workflow/use-required-fields-gate";

// Moves a card on the board, or changes its fields: shows the change right
// away, saves it, and puts it back if saving fails.
export function useMoveIssue(projectId: string) {
	const queryClient = useQueryClient();
	const issuesQueryKey = issuesQueryOptions({ projectId }).queryKey;
	const inFlight = useRef(0);
	const gate = useRequiredFieldsGate(projectId);

	const { mutate } = useMutation({
		mutationKey: ["move-issue", projectId],
		mutationFn: updateIssue,
		onMutate: async ({ id, state, before, after, ...fields }) => {
			inFlight.current += 1;
			await queryClient.cancelQueries({ queryKey: issuesQueryKey });

			const placement: Placement | undefined = before
				? { before }
				: after
					? { after }
					: undefined;

			let patch: Patch | undefined;
			queryClient.setQueryData(issuesQueryKey, (current) => {
				if (!current) return current;
				const { customFields, ...rest } = fields;
				const values = current.find((issue) => issue.id === id)?.customFields;
				const moved = moveProvisionally(current, id, {
					state,
					// A change names only the fields it sets, so the rest keep theirs.
					fields: customFields
						? {
								...rest,
								customFields: mergeCustomFieldValues(
									values ?? {},
									customFields,
								),
							}
						: rest,
					placement,
					now: Date.now(),
				});
				patch = moved.patch;
				return moved.items;
			});

			return { patch };
		},
		onSuccess: (saved) => {
			queryClient.setQueryData(issuesQueryKey, (current) =>
				current
					?.map((issue) =>
						issue.id === saved.id ? { ...issue, ...saved } : issue,
					)
					.sort(byRank),
			);
		},
		onError: (error, { id, state, before, after }, context) => {
			const moved = state !== undefined || before || after;
			toastError(
				error,
				moved
					? "Couldn't move the work item. Please try again."
					: "Couldn't save the change. Please try again.",
			);
			const patch = context?.patch;
			if (patch) {
				queryClient.setQueryData(
					issuesQueryKey,
					(current) =>
						current && revertPatchIn(current, id, patch).sort(byRank),
				);
			}
		},
		onSettled: (_saved, _error, { id }) => {
			const settled = invalidateItemPages(queryClient, id);
			// A failed move's undo keeps fields a later move changed, and that one
			// may have failed too, so the saved order gets the last word. Only the
			// last move to settle refetches: a list read while others are in flight
			// would put their cards back. Moves that answer together are all still
			// pending in each other's onSettled, so this counts them itself.
			inFlight.current -= 1;
			if (inFlight.current > 0) return settled;
			return Promise.all([
				settled,
				invalidateProjectRollups(queryClient, projectId),
				queryClient.invalidateQueries({ queryKey: issuesQueryKey }),
			]);
		},
	});

	// A move into a state that asks for fields the item lacks asks for them first.
	return (change: Parameters<typeof mutate>[0]) => {
		const issue = queryClient
			.getQueryData(issuesQueryKey)
			?.find((candidate) => candidate.id === change.id);
		if (!issue || change.state === undefined) return mutate(change);
		gate(issue, change, mutate);
	};
}
