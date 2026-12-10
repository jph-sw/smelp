import { useQueryClient } from "@tanstack/react-query";
import { issueQueryOptions } from "#/lib/data/issue";
import { statesQueryOptions } from "#/lib/data/state";
import { toastError } from "#/lib/errors";
import { orpc } from "#/lib/orpc";
import {
	missingRequiredFields,
	type RequiredFieldItem,
	requiredFieldsOf,
} from "#/lib/required-fields";
import { askForRequiredFields } from "./required-fields-dialog-store";

type Change = { state?: string } & Partial<
	Omit<RequiredFieldItem, "labelIds" | "description"> & {
		description: string;
	}
>;

// Stands between a change that moves an item and saving it. When the state
// it enters asks for fields the item lacks, a dialog asks for exactly those
// and the change goes on with them; a label is saved first, since the update
// doesn't carry labels. Otherwise the change is saved right away, in the same
// tick, so a dropped card doesn't flicker back.
export function useRequiredFieldsGate(projectId: string) {
	const queryClient = useQueryClient();

	return <C extends Change>(
		item: RequiredFieldItem & { id: string },
		change: C,
		// The change, with the fields the dialog filled in when it asked.
		save: (change: C) => void,
	) => {
		const stateId = change.state;
		if (stateId === undefined || stateId === "") return save(change);
		const state = queryClient
			.getQueryData(statesQueryOptions({ projectId }).queryKey)
			?.find((candidate) => candidate.id === stateId);
		const required = requiredFieldsOf(state);
		if (!state || required.length === 0) return save(change);

		const after: RequiredFieldItem = { ...item };
		for (const [key, value] of Object.entries(change)) {
			if (value !== undefined && key in after) {
				(after as Record<string, unknown>)[key] = value;
			}
		}
		const missing = missingRequiredFields(required, after);
		// A board card has no description, so it's read when a state asks for one.
		const unknownDescription =
			required.includes("description") && after.description === undefined;
		if (missing.length === 0 && !unknownDescription) return save(change);

		void (async () => {
			try {
				let lacking = missing;
				if (unknownDescription) {
					const full = await queryClient.fetchQuery(
						issueQueryOptions({ issueId: item.id }),
					);
					lacking = missingRequiredFields(required, {
						...after,
						description: full.description,
					});
					if (lacking.length === 0) return save(change);
				}
				const values = await askForRequiredFields({
					projectId,
					stateName: state.name,
					missing: lacking,
					action: "move",
				});
				if (!values) return;
				const { labelIds, ...rest } = values;
				if (labelIds) {
					await orpc.issue.setLabels({
						id: item.id,
						labelIds: [...new Set([...after.labelIds, ...labelIds])],
					});
				}
				save({ ...change, ...rest } as C);
			} catch (error) {
				toastError(error, "Couldn't move the work item. Please try again.");
			}
		})();
	};
}
