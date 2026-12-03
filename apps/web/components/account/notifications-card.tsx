import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import { Switch } from "#/components/ui/switch";
import { instanceStatusQueryOptions } from "#/lib/data/instance";
import {
	type NotificationPreferences,
	notificationPreferencesQueryOptions,
	updateNotificationPreferences,
} from "#/lib/data/notifications";
import { toastError } from "#/lib/errors";
import { disablePush, enablePush, pushSupported, resyncPush } from "#/lib/push";
import { SettingsSection } from "./settings-section";

type Kind = keyof NotificationPreferences;
type Channel = keyof NotificationPreferences[Kind];

const KINDS: { kind: Kind; label: string; channels?: Channel[] }[] = [
	{ kind: "mention", label: "Mentions" },
	{ kind: "reply", label: "Replies to your comments" },
	{ kind: "assigned", label: "Assigned to you" },
	{ kind: "comment", label: "Comments on items you watch" },
	{ kind: "status_changed", label: "State changes on items you watch" },
	{ kind: "due_soon", label: "Your items due soon" },
	{
		kind: "intake_report",
		label: "New reports in projects you triage",
		channels: ["inbox", "push"],
	},
];

const CHANNELS: { channel: Channel; label: string; phrase: string }[] = [
	{ channel: "inbox", label: "Inbox", phrase: "in the inbox" },
	{ channel: "email", label: "Email", phrase: "by email" },
	{ channel: "push", label: "Push", phrase: "by push" },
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
			<div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-x-6 gap-y-3 text-sm">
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
				{KINDS.map(({ kind, label, channels }) => (
					<div key={kind} className="contents">
						<span>{label}</span>
						{CHANNELS.map(({ channel, phrase }) =>
							channels && !channels.includes(channel) ? (
								<span
									key={channel}
									aria-hidden="true"
									className="text-center text-muted-foreground"
								>
									–
								</span>
							) : (
								<Switch
									key={channel}
									aria-label={`${label} ${phrase}`}
									checked={preferences?.[kind][channel] ?? false}
									disabled={!preferences || saving === `${kind}.${channel}`}
									onCheckedChange={(enabled) => change(kind, channel, enabled)}
								/>
							),
						)}
					</div>
				))}
			</div>
			<p className="text-xs text-muted-foreground">
				{status && !status.emailEnabled
					? "This install can't send email yet, so you'll only see notifications in your inbox."
					: "Email is off until you turn it on for a kind."}
			</p>
			<PushOnThisBrowser />
		</SettingsSection>
	);
}

// Push reaches only browsers it's turned on in, so the switches above do
// nothing for push until it's on here or somewhere else.
function PushOnThisBrowser() {
	const [supported] = useState(pushSupported);
	const [on, setOn] = useState<boolean | null>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!supported) return;
		resyncPush().then(
			(subscription) => setOn(subscription !== null),
			() => setOn(false),
		);
	}, [supported]);

	const toggle = async () => {
		setBusy(true);
		try {
			if (on) await disablePush();
			else await enablePush();
			setOn(!on);
		} catch (e) {
			toastError(e);
		} finally {
			setBusy(false);
		}
	};

	if (!supported) {
		return (
			<p className="text-xs text-muted-foreground">
				Push notifications need this site on HTTPS and a browser that supports
				them.
			</p>
		);
	}
	return (
		<div className="flex items-center justify-between gap-4 border-t pt-3 text-sm">
			<div>
				<p>Push on this browser</p>
				<p className="text-xs text-muted-foreground">
					{on
						? "This browser shows a system notification for each kind with push on."
						: "Turn it on to get system notifications here, even with smelp in a background tab."}
				</p>
			</div>
			<Button
				variant="outline"
				size="sm"
				disabled={on === null || busy}
				onClick={toggle}
			>
				{on ? "Turn off push" : "Turn on push"}
			</Button>
		</div>
	);
}
