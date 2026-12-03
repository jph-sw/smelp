import { ORPCError } from "@orpc/server";

// The plumbing an importer that reads a tracker's API needs between its fetch and
// its preview and apply: streaming the fetch's progress, and keeping what was read
// for an hour so the token isn't needed again.

const SNAPSHOT_TTL = 60 * 60 * 1000;

type Snapshot<D> = {
	workspaceId: string;
	userId: string;
	data: D;
	expiresAt: number;
};

export function snapshotStore<D>(expiredMessage: string) {
	const snapshots = new Map<string, Snapshot<D>>();

	function sweep() {
		const now = Date.now();
		for (const [id, snapshot] of snapshots) {
			if (snapshot.expiresAt <= now) snapshots.delete(id);
		}
	}

	return {
		/** Keeps what was read. One copy per person and workspace: a new one replaces the last. */
		put(workspaceId: string, userId: string, data: D) {
			sweep();
			for (const [id, snapshot] of snapshots) {
				if (
					snapshot.workspaceId === workspaceId &&
					snapshot.userId === userId
				) {
					snapshots.delete(id);
				}
			}
			const id = crypto.randomUUID();
			snapshots.set(id, {
				workspaceId,
				userId,
				data,
				expiresAt: Date.now() + SNAPSHOT_TTL,
			});
			return id;
		},
		get(id: string, workspaceId: string, userId: string): D {
			sweep();
			const snapshot = snapshots.get(id);
			if (
				!snapshot ||
				snapshot.workspaceId !== workspaceId ||
				snapshot.userId !== userId
			) {
				throw new ORPCError("NOT_FOUND", { message: expiredMessage });
			}
			return snapshot.data;
		},
		delete(id: string) {
			snapshots.delete(id);
		},
	};
}

/**
 * Runs a fetch, yielding its progress as it goes, and returns what it read. Its own
 * errors (the source's class) come back as BAD_REQUEST with their message. When the
 * caller stops listening, the fetch is aborted.
 */
export async function* streamFetch<P, D>(
	run: (signal: AbortSignal, onProgress: (progress: P) => void) => Promise<D>,
	SourceError: abstract new (...args: never[]) => Error,
): AsyncGenerator<{ type: "progress"; progress: P }, D> {
	const abort = new AbortController();
	// Set from the progress callback, which TypeScript can't follow.
	let latest = null as P | null;
	let wake: (() => void) | null = null;
	let finished = false;
	const job = run(abort.signal, (progress) => {
		latest = progress;
		wake?.();
	});
	// Its failure is read below, after the last progress went out.
	job
		.catch(() => undefined)
		.finally(() => {
			finished = true;
			wake?.();
		});

	try {
		while (!finished) {
			if (latest === null) {
				await new Promise<void>((resolve) => {
					wake = resolve;
				});
				wake = null;
			}
			const progress = latest;
			latest = null;
			if (progress !== null) yield { type: "progress", progress };
		}
		try {
			return await job;
		} catch (error) {
			if (error instanceof SourceError) {
				throw new ORPCError("BAD_REQUEST", { message: error.message });
			}
			throw error;
		}
	} finally {
		// The browser went away: stop asking the source.
		abort.abort();
	}
}
