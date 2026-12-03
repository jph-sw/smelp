import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

/** A workspace's own webhooks, or a project's when projectId is given. */
export type WebhookScope = { workspaceId: string; projectId?: string };

export type Webhook = Awaited<
	ReturnType<typeof orpc.webhooks.find>
>["webhooks"][number];

export type WebhookDelivery = Awaited<
	ReturnType<typeof orpc.webhooks.deliveries>
>[number];

export const webhooksQueryOptions = (scope: WebhookScope) =>
	queryOptions({
		queryKey: ["webhooks", scope.workspaceId, scope.projectId ?? null],
		queryFn: () => orpc.webhooks.find(scope),
	});

export const webhookDeliveriesQueryOptions = ({
	webhookId,
}: {
	webhookId: string;
}) =>
	queryOptions({
		queryKey: ["webhook-deliveries", webhookId],
		queryFn: () => orpc.webhooks.deliveries({ webhookId }),
	});

export const createWebhook = (
	input: Parameters<typeof orpc.webhooks.create>[0],
) => orpc.webhooks.create(input);

export const updateWebhook = (
	input: Parameters<typeof orpc.webhooks.update>[0],
) => orpc.webhooks.update(input);

export const regenerateWebhookSecret = (input: { webhookId: string }) =>
	orpc.webhooks.regenerateSecret(input);

export const deleteWebhook = (input: { webhookId: string }) =>
	orpc.webhooks.delete(input);

export const redeliverWebhook = (input: { deliveryId: string }) =>
	orpc.webhooks.redeliver(input);

export const testWebhook = (input: { webhookId: string }) =>
	orpc.webhooks.test(input);
