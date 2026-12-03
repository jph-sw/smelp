import { type DomainEvent, eventBus } from "@smelp/events";
import { readableProjectIds, resolveViewer } from "./access";
import { notificationsIdle } from "./notifications";

/** What changed, without the change itself: the web app refetches what it shows. */
export type LiveEvent = {
	kind: DomainEvent["type"];
	workspaceId: string;
	projectId: string;
	/** Work item keys whose own pages show the change, like "ABC-12". */
	itemIds: string[];
};

type Stream = {
	userId: string;
	workspaceId: string | null;
	send: (event: LiveEvent) => void;
};

// Under nginx's default 60 second proxy_read_timeout, so an idle stream stays open.
export const HEARTBEAT_MS = 20_000;
// Each open tab holds one, so this only stops a runaway client.
const STREAMS_PER_USER = 20;

const streams = new Set<Stream>();
const encoder = new TextEncoder();

// Only changes inside a project are sent, because project access decides who may hear of them.
export function liveEventOf(event: DomainEvent): LiveEvent | null {
	const payload = event.payload as {
		projectId?: unknown;
		issueId?: unknown;
		relatedId?: unknown;
	};
	if (typeof payload.projectId !== "string") return null;
	const itemIds: string[] = [];
	if (event.type.startsWith("issue.")) itemIds.push(event.entityId);
	if (typeof payload.issueId === "string") itemIds.push(payload.issueId);
	if (typeof payload.relatedId === "string") itemIds.push(payload.relatedId);
	return {
		kind: event.type,
		workspaceId: event.workspaceId,
		projectId: payload.projectId,
		itemIds,
	};
}

// Access is checked for every event, so someone removed from a project hears
// nothing more about it from then on.
async function deliver(event: LiveEvent) {
	const byUser = new Map<string, Stream[]>();
	for (const stream of streams) {
		if (stream.workspaceId && stream.workspaceId !== event.workspaceId) {
			continue;
		}
		byUser.set(stream.userId, [...(byUser.get(stream.userId) ?? []), stream]);
	}
	await Promise.all(
		[...byUser].map(async ([userId, userStreams]) => {
			const readable = await readableProjectIds({ kind: "user", userId }, [
				event.projectId,
			]);
			if (!readable.has(event.projectId)) return;
			for (const stream of userStreams) stream.send(event);
		}),
	);
}

eventBus.onAny(async (event) => {
	if (streams.size === 0) return;
	const live = liveEventOf(event);
	if (!live) return;
	// Waits for the other listeners of this event to start, then for the inbox
	// rows they write, so a refetch prompted by this event finds them.
	await Promise.resolve();
	await notificationsIdle();
	await deliver(live);
	// A moved item also leaves its old project's board, and its old key's page.
	if (event.type === "issue.moved") {
		await deliver({
			...live,
			projectId: event.payload.oldProjectId,
			itemIds: [event.payload.oldValue],
		});
	}
});

export function openLiveStreamCount() {
	return streams.size;
}

/**
 * A Server-Sent Events stream of what changes in the projects the caller can read.
 * `?workspace=<id>` narrows it to one workspace.
 */
export async function liveResponse(request: Request): Promise<Response> {
	if (request.method !== "GET") {
		return new Response("Method not allowed", {
			status: 405,
			headers: { Allow: "GET" },
		});
	}
	const viewer = await resolveViewer(request.headers).catch(() => null);
	if (viewer?.kind !== "user") {
		return new Response("Unauthorized", { status: 401 });
	}
	const { userId } = viewer;
	const open = [...streams].filter((stream) => stream.userId === userId);
	if (open.length >= STREAMS_PER_USER) {
		return new Response("Too many open streams", { status: 429 });
	}
	const workspaceId = new URL(request.url).searchParams.get("workspace");

	let stop = () => {};
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			let stopped = false;
			const write = (text: string) => {
				if (stopped) return;
				try {
					controller.enqueue(encoder.encode(text));
				} catch {
					stop();
				}
			};
			const stream: Stream = {
				userId,
				workspaceId,
				send: (event) =>
					write(`event: change\ndata: ${JSON.stringify(event)}\n\n`),
			};
			// Signing out, or revoking the token, ends the stream at the next heartbeat.
			const heartbeat = setInterval(async () => {
				const still = await resolveViewer(request.headers).catch(() => null);
				if (still?.kind !== "user" || still.userId !== userId) {
					stop();
					return;
				}
				write(": heartbeat\n\n");
			}, HEARTBEAT_MS);
			stop = () => {
				if (stopped) return;
				stopped = true;
				clearInterval(heartbeat);
				streams.delete(stream);
				try {
					controller.close();
				} catch {}
			};
			request.signal.addEventListener("abort", () => stop());
			streams.add(stream);
			write(": connected\n\n");
		},
		cancel() {
			stop();
		},
	});

	return new Response(body, {
		headers: {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-store, no-transform",
			// Tells nginx not to buffer the stream.
			"X-Accel-Buffering": "no",
		},
	});
}
