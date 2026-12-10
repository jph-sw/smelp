import type { RequiredField } from "@smelp/db";
import { useSyncExternalStore } from "react";
import {
	missingRequiredFields,
	type RequiredFieldItem,
	type RequiredFieldValues,
	requiredFieldsOf,
} from "#/lib/required-fields";

type RequiredStateRow = Parameters<typeof requiredFieldsOf>[0];

export type RequiredFieldsRequest = {
	projectId: string;
	stateName: string;
	missing: RequiredField[];
	/** "move" for an existing item, "create" for a new one. */
	action: "move" | "create";
	/** How many items a move takes along, when it's more than one. */
	count?: number;
};

type State =
	| { request: null }
	| {
			request: RequiredFieldsRequest;
			resolve: (values: RequiredFieldValues | null) => void;
	  };

let state: State = { request: null };
const listeners = new Set<() => void>();

function setState(next: State) {
	state = next;
	for (const listener of listeners) listener();
}

// Opens the dialog for the fields a state asks for. Resolves with what was
// filled in, or null when it's cancelled. A second request cancels the first.
export function askForRequiredFields(
	request: RequiredFieldsRequest,
): Promise<RequiredFieldValues | null> {
	if (state.request) state.resolve(null);
	return new Promise((resolve) => setState({ request, resolve }));
}

export function answerRequiredFields(values: RequiredFieldValues | null) {
	if (!state.request) return;
	const { resolve } = state;
	setState({ request: null });
	resolve(values);
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useRequiredFieldsRequest() {
	return useSyncExternalStore(subscribe, () => state.request);
}

// Before an item is created in a state, asks for what the state requires and
// the new item lacks. Resolves with {} when nothing is missing.
export async function askForCreateFields(
	projectId: string,
	state: (RequiredStateRow & { name: string }) | undefined,
	draft: RequiredFieldItem,
): Promise<RequiredFieldValues | null> {
	const missing = missingRequiredFields(requiredFieldsOf(state), draft);
	if (!state || missing.length === 0) return {};
	return askForRequiredFields({
		projectId,
		stateName: state.name,
		missing,
		action: "create",
	});
}
