import { createHmac } from "node:crypto";
import { DB, type tables, Utils } from "@smelp/db";
import type { DomainEvent, DomainEventType } from "@smelp/events";
import { eventBus } from "@smelp/events";
import { appUrlOutsideRequest } from "./app-url";
import {
	customFieldsOfProject,
	type ReadableCustomFields,
	readableCustomFieldsOfIssues,
} from "./custom-field-values";
import { outboundRefusal } from "./outbound-address";
import { version } from "./version";
import {
	type ChatMessage,
	chatMessage,
	chatRequest,
	type StoredEvent,
	testMessage,
} from "./webhook-formats";

const sql = new DB().sqlite;
const utils = new Utils();

/**
 * The events a webhook can be sent: everything that happens to a work item,
 * a report reaching the project's triage queue, and a release going out.
 */
export const WEBHOOK_EVENT_TYPES = [
	"issue.created",
	"issue.updated",
	"issue.status_changed",
	"issue.assigned",
	"issue.deleted",
	"issue.restored",
	"issue.moved",
	"issue.label_added",
	"issue.label_removed",
	"issue.custom_field_changed",
	"issue.relation_added",
	"issue.relation_removed",
	"issue.link_added",
	"issue.link_updated",
	"issue.link_removed",
	"issue.attachment_added",
	"issue.attachment_removed",
	"issue.pull_request_linked",
	"issue.pull_request_merged",
	"issue.pull_request_unlinked",
	"issue.release_added",
	"issue.release_removed",
	"comment.created",
	"comment.updated",
	"intake_report.created",
	"release.released",
] as const satisfies readonly DomainEventType[];

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];
type WebhookEvent = Extract<DomainEvent, { type: WebhookEventType }>;

const isWebhookEvent = (event: DomainEvent): event is WebhookEvent =>
	(WEBHOOK_EVENT_TYPES as readonly string[]).includes(event.type);

const TIMEOUT_MS = 10_000;
// The waits before each retry after a failed attempt, so an event is tried
// six times over about seven hours before it counts as failed.
const RETRY_DELAYS_MS = [30_000, 120_000, 600_000, 3_600_000, 6 * 3_600_000];
// While an attempt runs, its delivery isn't due again. If the process stops
// mid-attempt, the delivery is picked up again once this passes.
const LEASE_MS = TIMEOUT_MS + 50_000;
const CLAIM_BATCH = 20;
const DAY_MS = 24 * 3_600_000;

/** How many days the delivery log keeps finished deliveries. */
export const deliveryRetentionDays = () => {
	const days = Number(process.env.WEBHOOK_DELIVERY_RETENTION_DAYS);
	return Number.isFinite(days) && days > 0 ? days : 14;
};

/**
 * The signature a delivery carries in X-Smelp-Signature: an HMAC-SHA256 of the
 * timestamp header, a dot and the raw body, keyed with the webhook's secret.
 * Signing the timestamp lets a receiver refuse old deliveries replayed later.
 */
export function webhookSignature(
	secret: string,
	timestamp: string,
	body: string,
) {
	const digest = createHmac("sha256", secret)
		.update(`${timestamp}.${body}`)
		.digest("hex");
	return `sha256=${digest}`;
}

/**
 * The JSON body every webhook gets for an event, whatever it is sent to. A work
 * item event also carries the item's custom field values by name, as they are
 * when the event is queued.
 */
function eventBody(
	eventId: string,
	event: WebhookEvent,
	createdAt: number,
	fields: ReadableCustomFields | undefined,
) {
	return JSON.stringify({
		id: eventId,
		type: event.type,
		createdAt: new Date(createdAt).toISOString(),
		workspaceId: event.workspaceId,
		projectId: event.payload.projectId,
		actorId: event.actorId,
		entityId: event.entityId,
		payload: event.payload,
		...(fields ? { fields } : {}),
	});
}

async function currentFields(event: WebhookEvent) {
	if (!event.type.startsWith("issue.")) return undefined;
	const fields = await customFieldsOfProject(event.payload.projectId);
	const read = await readableCustomFieldsOfIssues(fields, [event.entityId]);
	return read(event.entityId);
}

type Delivery = tables["webhook_delivery"];
type Webhook = tables["webhook"];

type Outgoing = Pick<Delivery, "id" | "eventId" | "eventType" | "body">;

/**
 * What one attempt sends. Everything specific to the receiving end lives here,
 * so a webhook that posts to a chat service shapes its own request from the
 * same stored event.
 */
async function buildRequest(
	webhook: Webhook,
	outgoing: Outgoing,
	message?: ChatMessage,
): Promise<{ url: string; init: RequestInit }> {
	const timestamp = String(Math.floor(Date.now() / 1000));
	let url = webhook.url;
	let contentType = "application/json";
	let body = outgoing.body;
	if (webhook.format !== "json") {
		const chat = chatRequest(
			webhook.format,
			webhook.url,
			message ??
				(await chatMessage(
					JSON.parse(outgoing.body) as StoredEvent,
					appUrlOutsideRequest(webhook.appUrl),
				)),
		);
		({ url, contentType, body } = chat);
	}
	return {
		url,
		init: {
			method: "POST",
			headers: {
				"Content-Type": contentType,
				"User-Agent": `smelp-webhooks/${version}`,
				"X-Smelp-Event": outgoing.eventType,
				"X-Smelp-Event-Id": outgoing.eventId,
				"X-Smelp-Delivery": outgoing.id,
				"X-Smelp-Timestamp": timestamp,
				"X-Smelp-Signature": webhookSignature(webhook.secret, timestamp, body),
			},
			body,
		},
	};
}

/** Makes one attempt, and says what came back or why it failed. */
async function send(
	webhook: Webhook,
	outgoing: Outgoing,
	message?: ChatMessage,
): Promise<{ responseStatus: number | null; error: string | null }> {
	let responseStatus: number | null = null;
	let error: string | null = null;
	try {
		error = await outboundRefusal(webhook.url);
		if (error === null) {
			const request = await buildRequest(webhook, outgoing, message);
			// A redirect could point anywhere, including past the address check.
			const response = await fetch(request.url, {
				...request.init,
				redirect: "manual",
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			responseStatus = response.status;
			await response.body?.cancel().catch(() => {});
			if (!response.ok) error = `The address answered ${response.status}`;
		}
	} catch (failure) {
		error = failureMessage(failure);
	}
	return { responseStatus, error };
}

/**
 * Sends a made-up event right away, outside the delivery log, so whoever sets
 * the webhook up sees whether it arrives.
 */
export function sendTestMessage(
	webhook: Webhook,
	actor: { id: string; name: string },
) {
	const eventId = crypto.randomUUID();
	return send(
		webhook,
		{
			id: crypto.randomUUID(),
			eventId,
			eventType: "webhook.test",
			body: JSON.stringify({
				id: eventId,
				type: "webhook.test",
				createdAt: new Date().toISOString(),
				workspaceId: webhook.workspaceId,
				projectId: webhook.projectId,
				actorId: actor.id,
				entityId: webhook.id,
				payload: {},
			}),
		},
		testMessage(actor.name),
	);
}

// Tests wait on this instead of guessing how long the work takes.
const inFlight = new Set<Promise<unknown>>();
function track<T>(work: Promise<T>) {
	inFlight.add(work);
	const done = () => inFlight.delete(work);
	work.then(done, done);
	return work;
}
export async function webhooksIdle() {
	while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}

// Only the project an event happened in counts. A workspace webhook only hears
// about projects every workspace member may join, so a private project's items
// never leave through it; a private project gets a webhook of its own.
async function matchingWebhooks(event: WebhookEvent) {
	const projectIds = [event.payload.projectId];
	if (event.type === "issue.moved") projectIds.push(event.payload.oldProjectId);
	return (await sql`
		SELECT webhook.* FROM webhook
		WHERE webhook.workspaceId = ${event.workspaceId}
			AND webhook.active = 1
			AND EXISTS (SELECT 1 FROM json_each(webhook.events) WHERE value = ${event.type})
			AND (
				webhook.projectId IN ${sql(projectIds)}
				OR (
					webhook.projectId IS NULL
					AND EXISTS (
						SELECT 1 FROM project
						WHERE project.id = ${event.payload.projectId}
							AND project.workspaceId = webhook.workspaceId
							AND project.access = 'public'
					)
				)
			)
	`) as Webhook[];
}

async function enqueue(event: WebhookEvent) {
	const webhooks = await matchingWebhooks(event);
	if (webhooks.length === 0) return;
	const now = Date.now();
	const eventId = crypto.randomUUID();
	const body = eventBody(eventId, event, now, await currentFields(event));
	const rows: Delivery[] = webhooks.map((webhook) => ({
		id: crypto.randomUUID(),
		webhookId: webhook.id,
		eventId,
		eventType: event.type,
		body,
		status: "pending",
		attempts: 0,
		responseStatus: null,
		error: null,
		nextAttemptAt: now,
		createdAt: now,
		completedAt: null,
	}));
	await sql`INSERT INTO webhook_delivery ${sql(rows)}`;
	deliverDue();
}

/**
 * Queues an event for one webhook, whatever events it is set to get, the way
 * an automation rule's "send to webhook" action names it.
 */
export async function sendToWebhook(
	webhook: Webhook,
	event: {
		type: string;
		workspaceId: string;
		projectId: string;
		entityId: string;
		payload: Record<string, unknown>;
	},
) {
	const now = Date.now();
	const eventId = crypto.randomUUID();
	const fields = await readableCustomFieldsOfIssues(
		await customFieldsOfProject(event.projectId),
		[event.entityId],
	);
	const body = JSON.stringify({
		id: eventId,
		type: event.type,
		createdAt: new Date(now).toISOString(),
		workspaceId: event.workspaceId,
		projectId: event.projectId,
		actorId: null,
		entityId: event.entityId,
		payload: event.payload,
		fields: fields(event.entityId),
	});
	const row: Delivery = {
		id: crypto.randomUUID(),
		webhookId: webhook.id,
		eventId,
		eventType: event.type,
		body,
		status: "pending",
		attempts: 0,
		responseStatus: null,
		error: null,
		nextAttemptAt: now,
		createdAt: now,
		completedAt: null,
	};
	await sql`INSERT INTO webhook_delivery ${sql(row)}`;
	deliverDue();
}

/** Sends a delivery again, as a new entry in the log with the same event. */
export async function redeliver(delivery: Delivery) {
	const now = Date.now();
	const copy: Delivery = {
		...delivery,
		id: crypto.randomUUID(),
		status: "pending",
		attempts: 0,
		responseStatus: null,
		error: null,
		nextAttemptAt: now,
		createdAt: now,
		completedAt: null,
	};
	await sql`INSERT INTO webhook_delivery ${sql(copy)}`;
	deliverDue();
	return copy;
}

function failureMessage(error: unknown) {
	if (error instanceof DOMException && error.name === "TimeoutError") {
		return `No answer within ${TIMEOUT_MS / 1000} seconds`;
	}
	const message = error instanceof Error ? error.message : String(error);
	return `Couldn't reach the address: ${message}`.slice(0, 500);
}

async function attempt(delivery: Delivery) {
	const webhook = (
		await sql`SELECT * FROM webhook WHERE id = ${delivery.webhookId}`
	)[0] as Webhook | undefined;
	if (!webhook) return;

	const attempts = delivery.attempts + 1;
	const { responseStatus, error } =
		webhook.active === 1
			? await send(webhook, delivery)
			: { responseStatus: null, error: "The webhook is paused" };

	const now = Date.now();
	const retryIn =
		error !== null && webhook.active === 1
			? RETRY_DELAYS_MS[attempts - 1]
			: undefined;
	const status =
		error === null ? "succeeded" : retryIn !== undefined ? "pending" : "failed";
	await sql`
		UPDATE webhook_delivery SET
			status = ${status},
			attempts = ${attempts},
			responseStatus = ${responseStatus},
			error = ${error},
			nextAttemptAt = ${retryIn === undefined ? null : now + retryIn},
			completedAt = ${retryIn === undefined ? now : null}
		WHERE id = ${delivery.id}
	`;
}

// Takes the deliveries that are due, so a second run can't send them too. It
// reads first, so a sweep with nothing to do never waits for the write lock.
async function claimDue(now: number) {
	const due = await sql`
		SELECT 1 FROM webhook_delivery
		WHERE nextAttemptAt IS NOT NULL AND nextAttemptAt <= ${now}
		LIMIT 1
	`;
	if (due.length === 0) return [];
	return (await sql`
		UPDATE webhook_delivery SET nextAttemptAt = ${now + LEASE_MS}
		WHERE id IN (
			SELECT id FROM webhook_delivery
			WHERE nextAttemptAt IS NOT NULL AND nextAttemptAt <= ${now}
			ORDER BY nextAttemptAt
			LIMIT ${CLAIM_BATCH}
		)
		RETURNING *
	`) as Delivery[];
}

let running: Promise<void> | null = null;
let runAgain = false;
let wakeUp: ReturnType<typeof setTimeout> | undefined;

async function runDue(now?: number) {
	do {
		runAgain = false;
		for (;;) {
			const due = await claimDue(now ?? Date.now());
			if (due.length === 0) break;
			await Promise.all(due.map(attempt));
		}
	} while (runAgain);
	await scheduleNext();
}

// Wakes up when the next retry is due. Timers don't keep the process alive.
async function scheduleNext() {
	const next = (
		await sql`SELECT MIN(nextAttemptAt) AS at FROM webhook_delivery WHERE nextAttemptAt IS NOT NULL`
	)[0] as { at: number | null };
	clearTimeout(wakeUp);
	if (next.at === null) return;
	const wait = Math.min(Math.max(next.at - Date.now(), 0), DAY_MS);
	wakeUp = setTimeout(() => deliverDue(), wait);
	wakeUp.unref?.();
}

/**
 * Sends every delivery that is due, off the request path. Calls while a run is
 * going make it look again before it stops. Tests pass a later now to make
 * retries due without waiting.
 */
export function deliverDue(now?: number) {
	if (running) {
		runAgain = true;
		return running;
	}
	running = runDue(now)
		.catch((error) => {
			utils.logger.error(
				`Couldn't send webhooks: ${error instanceof Error ? error.message : error}`,
			);
		})
		.finally(() => {
			running = null;
		});
	return track(running);
}

/** Drops finished deliveries older than the retention period. */
export async function pruneDeliveries(now = Date.now()) {
	const before = now - deliveryRetentionDays() * DAY_MS;
	const stale = await sql`
		SELECT 1 FROM webhook_delivery
		WHERE createdAt < ${before} AND nextAttemptAt IS NULL
		LIMIT 1
	`;
	if (stale.length === 0) return;
	await sql`
		DELETE FROM webhook_delivery
		WHERE createdAt < ${before} AND nextAttemptAt IS NULL
	`;
}

/** Picks up deliveries left from before a restart, and prunes the log daily. */
export function startWebhookDelivery() {
	deliverDue();
	const prune = () =>
		pruneDeliveries().catch((error) =>
			utils.logger.warn("Webhook delivery cleanup failed", error),
		);
	prune();
	setInterval(prune, DAY_MS).unref?.();
}

eventBus.onAny((event) => {
	if (!isWebhookEvent(event)) return;
	return track(
		enqueue(event).catch((error) => {
			utils.logger.error(
				`Couldn't queue webhooks: ${error instanceof Error ? error.message : error}`,
			);
		}),
	);
});
