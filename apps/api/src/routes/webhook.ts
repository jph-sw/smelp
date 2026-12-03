import { randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import {
	requireProjectPermission,
	requireWorkspacePermission,
} from "../lib/access";
import { appUrlFromHeaders } from "../lib/app-url";
import { outboundRefusal } from "../lib/outbound-address";
import { CHAT_DEFAULT_EVENTS, WEBHOOK_FORMATS } from "../lib/webhook-formats";
import {
	redeliver,
	sendTestMessage,
	WEBHOOK_EVENT_TYPES,
} from "../lib/webhooks";
import { base } from "../orpc";

const sql = new DB().sqlite;

// Each delivery goes to every matching webhook, so one scope can't fan out
// without bound.
const MAX_WEBHOOKS_PER_SCOPE = 20;
const DELIVERIES_SHOWN = 50;

const Scope = v.object({
	workspaceId: v.string(),
	/** Left out for a webhook on the whole workspace. */
	projectId: v.optional(v.string()),
});
type Scope = v.InferOutput<typeof Scope>;

const Url = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(2000),
	v.url("Enter the address to send to, like https://example.com/hook"),
	v.regex(/^https?:\/\//i, "Enter an http or https address"),
);

const Events = v.pipe(
	v.array(v.picklist(WEBHOOK_EVENT_TYPES)),
	v.minLength(1, "Pick at least one event"),
	v.transform((events) => [...new Set(events)]),
);

const Format = v.picklist(WEBHOOK_FORMATS);

type Webhook = tables["webhook"];
type Delivery = tables["webhook_delivery"];

// The secret is left out on purpose: it is only shown when it is made.
const view = (webhook: Webhook) => ({
	id: webhook.id,
	workspaceId: webhook.workspaceId,
	projectId: webhook.projectId,
	url: webhook.url,
	format: webhook.format,
	events: JSON.parse(webhook.events) as string[],
	active: webhook.active === 1,
	createdAt: webhook.createdAt,
});

const deliveryView = (delivery: Delivery) => ({
	id: delivery.id,
	webhookId: delivery.webhookId,
	eventId: delivery.eventId,
	eventType: delivery.eventType,
	status: delivery.status,
	attempts: delivery.attempts,
	responseStatus: delivery.responseStatus,
	error: delivery.error,
	nextAttemptAt: delivery.nextAttemptAt,
	createdAt: delivery.createdAt,
	completedAt: delivery.completedAt,
});

const newSecret = () => `whsec_${randomBytes(32).toString("hex")}`;

// A project's webhooks are its admins' to manage, the workspace's its admins'.
async function requireScope(
	headers: Headers,
	scope: Scope,
	options: { allowArchived?: boolean } = {},
) {
	if (scope.projectId === undefined) {
		const { caller } = await requireWorkspacePermission(
			headers,
			scope.workspaceId,
			"space:update",
		);
		return caller;
	}
	const { caller, project } = await requireProjectPermission(
		headers,
		scope.projectId,
		"space:update",
		options,
	);
	if (project.workspaceId !== scope.workspaceId) {
		throw new ORPCError("NOT_FOUND");
	}
	return caller;
}

async function requireWebhook(
	headers: Headers,
	webhookId: string,
	options: { allowArchived?: boolean } = {},
) {
	const webhook = (
		await sql`SELECT * FROM webhook WHERE id = ${webhookId}`
	)[0] as Webhook | undefined;
	if (!webhook) throw new ORPCError("NOT_FOUND");
	await requireScope(
		headers,
		{
			workspaceId: webhook.workspaceId,
			projectId: webhook.projectId ?? undefined,
		},
		options,
	);
	return webhook;
}

async function requireReachable(url: string) {
	const refusal = await outboundRefusal(url);
	if (refusal) throw new ORPCError("BAD_REQUEST", { message: refusal });
}

const inScope = (scope: Scope) =>
	scope.projectId === undefined
		? sql`workspaceId = ${scope.workspaceId} AND projectId IS NULL`
		: sql`workspaceId = ${scope.workspaceId} AND projectId = ${scope.projectId}`;

export const findWebhooks = base
	.input(Scope)
	.handler(async ({ input, context }) => {
		await requireScope(context.headers, input, { allowArchived: true });
		const webhooks = (await sql`
			SELECT * FROM webhook WHERE ${inScope(input)}
			ORDER BY createdAt, rowid
		`) as Webhook[];
		return {
			webhooks: webhooks.map(view),
			eventTypes: [...WEBHOOK_EVENT_TYPES],
			formats: [...WEBHOOK_FORMATS],
			chatDefaultEvents: [...CHAT_DEFAULT_EVENTS],
		};
	});

export const createWebhook = base
	.input(
		v.object({
			...Scope.entries,
			url: Url,
			events: Events,
			format: v.optional(Format, "json"),
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireScope(context.headers, input);
		await requireReachable(input.url);
		const { count } = (
			await sql`SELECT COUNT(*) AS count FROM webhook WHERE ${inScope(input)}`
		)[0] as { count: number };
		if (count >= MAX_WEBHOOKS_PER_SCOPE) {
			throw new ORPCError("BAD_REQUEST", {
				message: `There can be at most ${MAX_WEBHOOKS_PER_SCOPE} webhooks here`,
			});
		}
		const webhook: Webhook = {
			id: crypto.randomUUID(),
			workspaceId: input.workspaceId,
			projectId: input.projectId ?? null,
			url: input.url,
			events: JSON.stringify(input.events),
			secret: newSecret(),
			active: 1,
			format: input.format,
			appUrl: appUrlFromHeaders(context.headers),
			createdBy: caller.userId,
			createdAt: Date.now(),
		};
		await sql`INSERT INTO webhook ${sql(webhook)}`;
		return { ...view(webhook), secret: webhook.secret };
	});

export const updateWebhook = base
	.input(
		v.object({
			webhookId: v.string(),
			url: v.optional(Url),
			events: v.optional(Events),
			format: v.optional(Format),
			active: v.optional(v.boolean()),
		}),
	)
	.handler(async ({ input, context }) => {
		const webhook = await requireWebhook(context.headers, input.webhookId);
		if (input.url !== undefined) await requireReachable(input.url);
		const changed: Webhook = {
			...webhook,
			url: input.url ?? webhook.url,
			format: input.format ?? webhook.format,
			appUrl: appUrlFromHeaders(context.headers),
			events:
				input.events === undefined
					? webhook.events
					: JSON.stringify(input.events),
			active:
				input.active === undefined ? webhook.active : input.active ? 1 : 0,
		};
		await sql`
			UPDATE webhook SET
				url = ${changed.url},
				format = ${changed.format},
				appUrl = ${changed.appUrl},
				events = ${changed.events},
				active = ${changed.active}
			WHERE id = ${webhook.id}
		`;
		return view(changed);
	});

export const regenerateWebhookSecret = base
	.input(v.object({ webhookId: v.string() }))
	.handler(async ({ input, context }) => {
		const webhook = await requireWebhook(context.headers, input.webhookId);
		const secret = newSecret();
		await sql`UPDATE webhook SET secret = ${secret} WHERE id = ${webhook.id}`;
		return { ...view(webhook), secret };
	});

export const deleteWebhook = base
	.input(v.object({ webhookId: v.string() }))
	.handler(async ({ input, context }) => {
		const webhook = await requireWebhook(context.headers, input.webhookId, {
			allowArchived: true,
		});
		await sql`DELETE FROM webhook WHERE id = ${webhook.id}`;
		return { webhookId: webhook.id };
	});

export const findWebhookDeliveries = base
	.input(v.object({ webhookId: v.string() }))
	.handler(async ({ input, context }) => {
		const webhook = await requireWebhook(context.headers, input.webhookId, {
			allowArchived: true,
		});
		const deliveries = (await sql`
			SELECT * FROM webhook_delivery WHERE webhookId = ${webhook.id}
			ORDER BY createdAt DESC, rowid DESC
			LIMIT ${DELIVERIES_SHOWN}
		`) as Delivery[];
		return deliveries.map(deliveryView);
	});

export const redeliverWebhook = base
	.input(v.object({ deliveryId: v.string() }))
	.handler(async ({ input, context }) => {
		const delivery = (
			await sql`SELECT * FROM webhook_delivery WHERE id = ${input.deliveryId}`
		)[0] as Delivery | undefined;
		if (!delivery) throw new ORPCError("NOT_FOUND");
		await requireWebhook(context.headers, delivery.webhookId);
		return deliveryView(await redeliver(delivery));
	});

export const testWebhook = base
	.input(v.object({ webhookId: v.string() }))
	.handler(async ({ input, context }) => {
		const webhook = await requireWebhook(context.headers, input.webhookId);
		const caller = await requireScope(context.headers, {
			workspaceId: webhook.workspaceId,
			projectId: webhook.projectId ?? undefined,
		});
		const user = (
			await sql`SELECT displayName, fullName FROM auth_user WHERE id = ${caller.userId}`
		)[0] as Pick<tables["auth_user"], "displayName" | "fullName"> | undefined;
		return sendTestMessage(webhook, {
			id: caller.userId,
			name: user?.displayName || user?.fullName || "Someone",
		});
	});
