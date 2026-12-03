export type WebhookFormat =
	| "json"
	| "slack"
	| "discord"
	| "mattermost"
	| "ntfy";

export type webhook = {
	id: string;
	workspaceId: string;
	/** Null for a webhook on the whole workspace. */
	projectId: string | null;
	url: string;
	/** A JSON array of the event types it is sent. */
	events: string;
	secret: string;
	/** 1 while deliveries go out; 0 while it is paused. */
	active: number;
	/** What the request looks like: smelp's signed JSON, or a chat service's message. */
	format: WebhookFormat;
	/** Where smelp was reached when the webhook was saved, for links in chat messages. */
	appUrl: string | null;
	createdBy: string | null;
	createdAt: number;
};

export type WebhookDeliveryStatus = "pending" | "succeeded" | "failed";

export type webhook_delivery = {
	id: string;
	webhookId: string;
	/** The same for every delivery of one event, so a receiver can drop repeats. */
	eventId: string;
	eventType: string;
	/** The exact JSON sent. */
	body: string;
	status: WebhookDeliveryStatus;
	attempts: number;
	/** The last attempt's HTTP status, null if it got no response. */
	responseStatus: number | null;
	/** Why the last attempt failed, when it did. */
	error: string | null;
	/** When it is next due, or null once it succeeded or gave up. */
	nextAttemptAt: number | null;
	createdAt: number;
	completedAt: number | null;
};
