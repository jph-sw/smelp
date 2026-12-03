import type { NotificationType } from "./notification";

export type NotificationChannel = "inbox" | "email";

/** A choice that differs from the default: inbox on, email off. */
export type notification_preference = {
	userId: string;
	type: NotificationType;
	channel: NotificationChannel;
	enabled: number;
};
