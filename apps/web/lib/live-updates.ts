import type { LiveEvent } from "@smelp/api";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

// Lists that gather items from across a workspace, or name a cycle or module
// rather than a project, so a change anywhere may show in them.
const WORKSPACE_WIDE = new Set([
	"my-issues",
	"notifications",
	"notification-count",
	"workspace-activity",
	"projects",
	"issue-search",
	"recent-issues",
	"work-item-key-links",
	"cycle",
	"module",
]);

/** Whether a cached query may show something these events changed. */
export function isAffected(
	queryKey: readonly unknown[],
	events: readonly LiveEvent[],
) {
	const [head, ...rest] = queryKey;
	if (typeof head === "string" && WORKSPACE_WIDE.has(head)) return true;
	const ids = new Set(
		events.flatMap((event) => [event.projectId, ...event.itemIds]),
	);
	return rest.some((part) =>
		typeof part === "string"
			? ids.has(part)
			: Array.isArray(part) && part.some((id) => ids.has(id)),
	);
}

const BATCH_MS = 100;
const MUTATION_WAIT_MS = 250;
const MAX_RETRY_MS = 30_000;

type EventSourceLike = Pick<
	EventSource,
	"addEventListener" | "close" | "onerror" | "onopen"
>;

/**
 * Follows the workspace's live stream and refetches what its events touch.
 * Returns a function that stops it.
 */
export function startLiveUpdates(
	queryClient: QueryClient,
	workspaceId: string,
	open: (url: string) => EventSourceLike = (url) => new EventSource(url),
) {
	const url = `/api/live?workspace=${encodeURIComponent(workspaceId)}`;
	let source: EventSourceLike | null = null;
	let failures = 0;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let flushTimer: ReturnType<typeof setTimeout> | undefined;
	let pending: LiveEvent[] = [];

	// A refetch while this tab's own change is saving could put back what it just
	// replaced on screen, so it waits for the save.
	const flush = () => {
		if (queryClient.isMutating() > 0) {
			flushTimer = setTimeout(flush, MUTATION_WAIT_MS);
			return;
		}
		flushTimer = undefined;
		const events = pending;
		pending = [];
		void queryClient.invalidateQueries({
			predicate: (query) => isAffected(query.queryKey, events),
		});
	};

	const connect = () => {
		const current = open(url);
		source = current;
		current.onopen = () => {
			// Whatever changed while the stream was down was never sent.
			if (failures > 0) void queryClient.invalidateQueries();
			failures = 0;
		};
		current.addEventListener("change", (message) => {
			pending.push(JSON.parse((message as MessageEvent<string>).data));
			flushTimer ??= setTimeout(flush, BATCH_MS);
		});
		// The browser would retry by itself, but not after a refusal such as an
		// expired sign-in, so it retries here instead, backing off.
		current.onerror = () => {
			current.close();
			source = null;
			const delay = Math.min(MAX_RETRY_MS, 1000 * 2 ** failures);
			failures += 1;
			retryTimer = setTimeout(connect, delay * (0.5 + Math.random() / 2));
		};
	};

	connect();
	return () => {
		clearTimeout(retryTimer);
		clearTimeout(flushTimer);
		source?.close();
		source = null;
	};
}

/** Keeps this tab up to date with changes others make in the workspace. */
export function useLiveUpdates(workspaceId: string | null) {
	const queryClient = useQueryClient();
	useEffect(
		() =>
			workspaceId ? startLiveUpdates(queryClient, workspaceId) : undefined,
		[queryClient, workspaceId],
	);
}
