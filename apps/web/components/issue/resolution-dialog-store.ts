import { useSyncExternalStore } from "react";

export type ResolutionRequest = {
	projectId: string;
	/** The cancelled state the items move to. */
	stateName: string;
	/** The item being cancelled, or the items when there are several. */
	issueIds: string[];
};

type Asked = ResolutionRequest & {
	/** Counts requests, so each starts a fresh form. */
	key: number;
};

type State = {
	open: boolean;
	// The last request stays while the dialog closes, so its text holds still.
	request: Asked | null;
	resolve: ((id: string | null) => void) | null;
};

let state: State = { open: false, request: null, resolve: null };
let asked = 0;
const listeners = new Set<() => void>();

function setState(next: State) {
	state = next;
	for (const listener of listeners) listener();
}

// Opens the dialog that asks why items are cancelled. Resolves with the chosen
// resolution's id, or null when it's dismissed. A second request cancels the
// first.
export function askForResolution(
	request: ResolutionRequest,
): Promise<string | null> {
	state.resolve?.(null);
	asked += 1;
	return new Promise((resolve) =>
		setState({ open: true, request: { ...request, key: asked }, resolve }),
	);
}

export function answerResolution(resolutionId: string | null) {
	const { resolve } = state;
	if (!resolve) return;
	setState({ ...state, open: false, resolve: null });
	resolve(resolutionId);
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useResolutionRequest() {
	return useSyncExternalStore(subscribe, () => state);
}
