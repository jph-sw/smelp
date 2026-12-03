import type { NotificationType } from "./notification";

export type NotificationChannel = "inbox" | "email" | "push";

/**
 * A choice that differs from the default: inbox on, email off, and push on only
 * for mentions and assignments.
 */
export type notification_preference = {
	userId: string;
	type: NotificationType;
	channel: NotificationChannel;
	enabled: number;
};
