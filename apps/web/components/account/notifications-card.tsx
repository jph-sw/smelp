import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Switch } from "#/components/ui/switch";
import { instanceStatusQueryOptions } from "#/lib/data/instance";
import {
	type NotificationPreferences,
	notificationPreferencesQueryOptions,
	updateNotificationPreferences,
} from "#/lib/data/notifications";
import { toastError } from "#/lib/errors";
import { SettingsSection } from "./settings-section";

type Kind = keyof NotificationPreferences;
type Channel = keyof NotificationPreferences[Kind];

const KINDS: { kind: Kind; label: string }[] = [
	{ kind: "mention", label: "Mentions" },
	{ kind: "assigned", label: "Assigned to you" },
	{ kind: "comment", label: "Comments on items you watch" },
	{ kind: "status_changed", label: "State changes on items you watch" },
];

const CHANNELS: { channel: Channel; label: string; phrase: string }[] = [
	{ channel: "inbox", label: "Inbox", phrase: "in the inbox" },
	{ channel: "email", label: "Email", phrase: "by email" },
];

export function NotificationsCard() {
	const queryClient = useQueryClient();
	const { data: status } = useQuery(instanceStatusQueryOptions);
	const { data: preferences } = useQuery(notificationPreferencesQueryOptions);
	const [saving, setSaving] = useState<string | null>(null);

	const change = async (kind: Kind, channel: Channel, enabled: boolean) => {
		setSaving(`${kind}.${channel}`);
		try {
			queryClient.setQueryData(
				notificationPreferencesQueryOptions.queryKey,
				await updateNotificationPreferences({ [kind]: { [channel]: enabled } }),
			);
		} catch (e) {
			toastError(e);
		} finally {
			setSaving(null);
		}
	};

	return (
		<SettingsSection
			title="Notifications"
			description="Choose where each kind of notification reaches you."
			className="space-y-3"
		>
			<div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-6 gap-y-3 text-sm">
				<span aria-hidden="true" />
				{CHANNELS.map(({ channel, label }) => (
					<span
						key={channel}
						aria-hidden="true"
						className="text-xs font-medium text-muted-foreground"
					>
						{label}
					</span>
				))}
				{KINDS.map(({ kind, label }) => (
					<div key={kind} className="contents">
						<span>{label}</span>
						{CHANNELS.map(({ channel, phrase }) => (
							<Switch
								key={channel}
								aria-label={`${label} ${phrase}`}
								checked={preferences?.[kind][channel] ?? false}
								disabled={!preferences || saving === `${kind}.${channel}`}
								onCheckedChange={(enabled) => change(kind, channel, enabled)}
							/>
						))}
					</div>
				))}
			</div>
			<p className="text-xs text-muted-foreground">
				{status && !status.emailEnabled
					? "This install can't send email yet, so you'll only see notifications in your inbox."
					: "Email is off until you turn it on for a kind."}
			</p>
		</SettingsSection>
	);
}
