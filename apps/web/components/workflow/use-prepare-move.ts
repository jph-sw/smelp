import type { RequiredField } from "@smelp/db";
import { useQueryClient } from "@tanstack/react-query";
import {
	type BulkChange,
	bulkUpdateIssues,
	issuesQueryOptions,
	updateIssue,
} from "#/lib/data/issue";
import { statesQueryOptions } from "#/lib/data/state";
import {
	lackingByField,
	type RequiredFieldValues,
	requiredFieldsOf,
} from "#/lib/required-fields";
import { askForResolution } from "../issue/resolution-dialog-store";
import { askForRequiredFields } from "./required-fields-dialog-store";
import { useRequiredFieldsGate } from "./use-required-fields-gate";

/** A bulk move, ready to send: fill in what's missing first, then the change. */
export type PreparedBulkMove = BulkChange & { fill?: () => Promise<void> };

// The bulk update sets one value on every item it names.
const BULK_FIELD: Partial<
	Record<RequiredField, (values: RequiredFieldValues) => Partial<BulkChange>>
> = {
	assignee: (values) => ({ assignee: values.assignee }),
	priority: (values) => ({ priority: values.priority }),
	cycle: (values) => ({ cycleId: values.cycleId }),
	module: (values) => ({ moduleId: values.moduleId }),
	label: (values) => ({ addLabelIds: values.labelIds }),
};

// Per-item updates, a few at a time, for what the bulk update can't set.
async function updateEach(
	ids: string[],
	change: { estimate: number } | { dueDate: string },
) {
	for (let start = 0; start < ids.length; start += 10) {
		await Promise.all(
			ids.slice(start, start + 10).map((id) => updateIssue({ id, ...change })),
		);
	}
}

// Every place that moves an item to another state goes through here, so a
// state's rules ask the same questions, in the same order, wherever the move
// starts: why the items are cancelled, then the fields the state requires and
// they lack. Everything answered saves with the move.
export function usePrepareMove(projectId: string) {
	const queryClient = useQueryClient();
	const gate = useRequiredFieldsGate(projectId);
	const cards = () =>
		queryClient.getQueryData(issuesQueryOptions({ projectId }).queryKey) ?? [];
	const stateOf = (stateId: string) =>
		queryClient
			.getQueryData(statesQueryOptions({ projectId }).queryKey)
			?.find((candidate) => candidate.id === stateId);

	// One item. Saved in the same tick when nothing needs asking, so a dropped
	// card doesn't flicker back.
	const move = <
		C extends { id: string; state?: string; resolutionId?: string },
	>(
		change: C,
		save: (change: C) => void,
	) => {
		const item = cards().find((card) => card.id === change.id);
		if (!item || change.state === undefined) return save(change);
		const state = stateOf(change.state);
		if (
			state?.group !== "cancelled" ||
			item.state === state.id ||
			change.resolutionId !== undefined
		) {
			return gate(item, change, save);
		}
		void askForResolution({
			projectId,
			stateName: state.name,
			issueIds: [item.id],
		}).then((resolutionId) => {
			if (resolutionId) gate(item, { ...change, resolutionId }, save);
		});
	};

	// Many items into one state. Resolves with null when a dialog is dismissed.
	// A field every item lacks goes in the move itself, so the two save
	// together; one only some lack is filled on those first, leaving the others'
	// own values alone.
	const moveMany = async (
		ids: string[],
		stateId: string,
	): Promise<PreparedBulkMove | null> => {
		const change: PreparedBulkMove = { state: stateId };
		const state = stateOf(stateId);
		const wanted = new Set(ids);
		const moving = cards().filter(
			(card) => wanted.has(card.id) && card.state !== stateId,
		);
		if (state?.group === "cancelled" && moving.length > 0) {
			const resolutionId = await askForResolution({
				projectId,
				stateName: state.name,
				issueIds: moving.map((card) => card.id),
			});
			if (!resolutionId) return null;
			change.resolutionId = resolutionId;
		}
		const lacking = lackingByField(requiredFieldsOf(state), moving);
		if (!state || lacking.size === 0) return change;

		const values = await askForRequiredFields({
			projectId,
			stateName: state.name,
			missing: [...lacking.keys()],
			action: "move",
			count: moving.length,
		});
		if (!values) return null;

		const fills: (() => Promise<unknown>)[] = [];
		for (const [field, lackingIds] of lacking) {
			const bulk = BULK_FIELD[field]?.(values);
			if (bulk && lackingIds.length === wanted.size) {
				Object.assign(change, bulk);
			} else if (bulk) {
				fills.push(() =>
					bulkUpdateIssues({ projectId, ids: lackingIds, ...bulk }),
				);
			} else if (field === "estimate" && values.estimate !== undefined) {
				const estimate = values.estimate;
				fills.push(() => updateEach(lackingIds, { estimate }));
			} else if (field === "dueDate" && values.dueDate !== undefined) {
				const dueDate = values.dueDate;
				fills.push(() => updateEach(lackingIds, { dueDate }));
			}
		}
		if (fills.length > 0) {
			change.fill = async () => {
				for (const fill of fills) await fill();
			};
		}
		return change;
	};

	return { move, moveMany };
}
