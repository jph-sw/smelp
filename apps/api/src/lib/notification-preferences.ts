import { DB, type tables } from "@smelp/db";

const sql = new DB().sqlite;

type NotificationType = tables["notification"]["type"];
export type NotificationChannel = tables["notification_preference"]["channel"];

const TYPES: Record<NotificationType, true> = {
	mention: true,
	assigned: true,
	reply: true,
	comment: true,
	status_changed: true,
	due_soon: true,
	intake_report: true,
	automation: true,
	approval_requested: true,
};
export const NOTIFICATION_TYPES = Object.keys(TYPES) as NotificationType[];

// Push is for what needs you now, so it starts on only for mentions, replies
// and assignments. It reaches only browsers someone has turned it on in.
const CHANNEL_DEFAULTS: Record<NotificationChannel, boolean> = {
	inbox: true,
	email: false,
	push: false,
};
export const NOTIFICATION_CHANNELS = Object.keys(
	CHANNEL_DEFAULTS,
) as NotificationChannel[];
const PUSHED_BY_DEFAULT: NotificationType[] = ["mention", "reply", "assigned"];

const isDefault = (type: NotificationType, channel: NotificationChannel) =>
	channel === "push"
		? PUSHED_BY_DEFAULT.includes(type)
		: CHANNEL_DEFAULTS[channel];

export type NotificationPreferences = Record<
	NotificationType,
	Record<NotificationChannel, boolean>
>;

function defaults(): NotificationPreferences {
	return Object.fromEntries(
		NOTIFICATION_TYPES.map((type) => [
			type,
			Object.fromEntries(
				NOTIFICATION_CHANNELS.map((channel) => [
					channel,
					isDefault(type, channel),
				]),
			),
		]),
	) as NotificationPreferences;
}

// Everyone's choices in one query, with the defaults filled in, so a fan-out
// costs the same however many people it reaches.
export async function preferencesOf(userIds: string[]) {
	const preferences = new Map(userIds.map((id) => [id, defaults()]));
	if (userIds.length === 0) return preferences;
	const rows = (await sql`
		SELECT userId, type, channel, enabled FROM notification_preference
		WHERE userId IN ${sql(userIds)}
	`) as tables["notification_preference"][];
	for (const row of rows) {
		const choices = preferences.get(row.userId)?.[row.type];
		if (choices && row.channel in choices) {
			choices[row.channel] = row.enabled === 1;
		}
	}
	return preferences;
}

export async function preferencesFor(userId: string) {
	return (await preferencesOf([userId])).get(userId) ?? defaults();
}

export type PreferenceChanges = Partial<
	Record<NotificationType, Partial<Record<NotificationChannel, boolean>>>
>;

export async function changePreferences(
	userId: string,
	changes: PreferenceChanges,
) {
	const rows = NOTIFICATION_TYPES.flatMap((type) =>
		NOTIFICATION_CHANNELS.flatMap((channel) => {
			const enabled = changes[type]?.[channel];
			return enabled === undefined ? [] : [{ type, channel, enabled }];
		}),
	);
	await sql.begin(async (tx) => {
		for (const { type, channel, enabled } of rows) {
			if (enabled === isDefault(type, channel)) {
				await tx`
					DELETE FROM notification_preference
					WHERE userId = ${userId} AND type = ${type} AND channel = ${channel}
				`;
			} else {
				await tx`
					INSERT INTO notification_preference ${tx({
						userId,
						type,
						channel,
						enabled: enabled ? 1 : 0,
					})}
					ON CONFLICT (userId, type, channel) DO UPDATE SET enabled = excluded.enabled
				`;
			}
		}
	});
	return preferencesFor(userId);
}
