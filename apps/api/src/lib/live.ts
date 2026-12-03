import { Auth } from "@smelp/auth";
import { DB, type tables } from "@smelp/db";
import { type DomainEvent, eventBus } from "@smelp/events";
import { readableProjectIds, resolveViewer, workspaceAccess } from "./access";
import { notificationsIdle } from "./notifications";

const sql = new DB().sqlite;
const auth = new Auth();

/** What changed, without the change itself: the web app refetches what it shows. */
export type LiveEvent = {
	kind: DomainEvent["type"];
	workspaceId: string;
	/** Null for a change to the workspace itself, like its members. */
	projectId: string | null;
	/** Work item keys whose own pages show the change, like "ABC-12". */
	itemIds: string[];
};

/** Who may hear of an event. */
type Audience =
	| { kind: "project"; projectId: string }
	// Members of the workspace, plus anyone named, like a member just removed.
	| { kind: "workspace"; alsoUserIds: string[] }
	// What's gone can't be checked, so its event names who could see it.
	| { kind: "users"; userIds: string[] };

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

export function liveEventOf(event: DomainEvent): LiveEvent | null {
	return liveDeliveryOf(event)?.event ?? null;
}

function liveDeliveryOf(
	event: DomainEvent,
): { event: LiveEvent; audience: Audience } | null {
	const workspaceWide = (audience: Audience) => ({
		event: {
			kind: event.type,
			workspaceId: event.workspaceId,
			projectId: null,
			itemIds: [],
		},
		audience,
	});
	switch (event.type) {
		case "workspace.member_invited":
		case "workspace.member_joined":
		case "workspace.member_role_changed":
			return workspaceWide({ kind: "workspace", alsoUserIds: [] });
		// The removed member hears of it too, so their own list of workspaces refreshes.
		case "workspace.member_removed":
			return workspaceWide({
				kind: "workspace",
				alsoUserIds: [event.payload.userId],
			});
		case "workspace.deleted":
			return workspaceWide({
				kind: "users",
				userIds: event.payload.memberIds,
			});
		case "project.deleted":
			return {
				event: {
					kind: event.type,
					workspaceId: event.workspaceId,
					projectId: event.payload.projectId,
					itemIds: [],
				},
				audience: { kind: "users", userIds: event.payload.memberIds },
			};
	}
	const payload = event.payload as {
		projectId?: unknown;
		issueId?: unknown;
		relatedId?: unknown;
	};
	// Other events outside a project, like a sign-in, aren't for anyone else to hear.
	if (typeof payload.projectId !== "string") return null;
	const itemIds: string[] = [];
	if (event.type.startsWith("issue.")) itemIds.push(event.entityId);
	if (typeof payload.issueId === "string") itemIds.push(payload.issueId);
	if (typeof payload.relatedId === "string") itemIds.push(payload.relatedId);
	return {
		event: {
			kind: event.type,
			workspaceId: event.workspaceId,
			projectId: payload.projectId,
			itemIds,
		},
		audience: { kind: "project", projectId: payload.projectId },
	};
}

async function hears(
	userId: string,
	audience: Audience,
	workspace: () => Promise<tables["workspace"] | undefined>,
) {
	switch (audience.kind) {
		case "project":
			return (
				await readableProjectIds({ kind: "user", userId }, [audience.projectId])
			).has(audience.projectId);
		case "workspace": {
			if (audience.alsoUserIds.includes(userId)) return true;
			const found = await workspace();
			if (!found) return false;
			// Visitors to a public workspace see its boards, not who belongs to it.
			const access = await workspaceAccess({ kind: "user", userId }, found);
			return access.kind === "member" || access.kind === "instanceAdmin";
		}
		case "users":
			return (
				audience.userIds.includes(userId) ||
				(await auth.isInstanceAdmin(userId))
			);
	}
}

// Access is checked for every event, so someone removed from a project hears
// nothing more about it from then on.
async function deliver(event: LiveEvent, audience: Audience) {
	const byUser = new Map<string, Stream[]>();
	for (const stream of streams) {
		if (stream.workspaceId && stream.workspaceId !== event.workspaceId) {
			continue;
		}
		byUser.set(stream.userId, [...(byUser.get(stream.userId) ?? []), stream]);
	}
	let found: Promise<tables["workspace"] | undefined> | undefined;
	const workspace = () => {
		found ??= sql`SELECT * FROM workspace WHERE id = ${event.workspaceId}`.then(
			(rows) => (rows as tables["workspace"][])[0],
		);
		return found;
	};
	await Promise.all(
		[...byUser].map(async ([userId, userStreams]) => {
			if (!(await hears(userId, audience, workspace))) return;
			for (const stream of userStreams) stream.send(event);
		}),
	);
}

eventBus.onAny(async (event) => {
	if (streams.size === 0) return;
	const delivery = liveDeliveryOf(event);
	if (!delivery) return;
	// Waits for the other listeners of this event to start, then for the inbox
	// rows they write, so a refetch prompted by this event finds them.
	await Promise.resolve();
	await notificationsIdle();
	await deliver(delivery.event, delivery.audience);
	// A moved item also leaves its old project's board, and its old key's page.
	if (event.type === "issue.moved") {
		const oldProjectId = event.payload.oldProjectId;
		await deliver(
			{
				...delivery.event,
				projectId: oldProjectId,
				itemIds: [event.payload.oldValue],
			},
			{ kind: "project", projectId: oldProjectId },
		);
	}
});

export function openLiveStreamCount() {
	return streams.size;
}

/**
 * A Server-Sent Events stream of what changes in the projects the caller can read,
 * and in the membership of the workspaces they belong to.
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
