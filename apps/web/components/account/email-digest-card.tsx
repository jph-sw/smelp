import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Switch } from "#/components/ui/switch";
import {
	type EmailDigest,
	emailDigestQueryOptions,
	updateEmailDigest,
} from "#/lib/data/notifications";
import { toastError } from "#/lib/errors";
import { SettingsSection } from "./settings-section";

type Frequency = EmailDigest["frequency"];

const FREQUENCIES: { label: string; value: Frequency }[] = [
	{ label: "Immediately", value: "immediately" },
	{ label: "Daily digest", value: "daily" },
	{ label: "Weekly digest", value: "weekly" },
];

export const WEEKDAYS = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
].map((label, day) => ({ label, value: String(day) }));

export const HOURS = Array.from({ length: 24 }, (_, hour) => ({
	label: `${String(hour).padStart(2, "0")}:00`,
	value: String(hour),
}));

export const browserTimeZone = () =>
	Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function Choice({
	label,
	items,
	value,
	disabled,
	onChange,
}: {
	label: string;
	items: { label: string; value: string }[];
	value: string;
	disabled: boolean;
	onChange: (value: string) => void;
}) {
	return (
		<div className="flex items-center justify-between gap-4 text-sm">
			<span aria-hidden="true">{label}</span>
			<Select
				items={items}
				value={value}
				disabled={disabled}
				onValueChange={(next) => next && onChange(next)}
			>
				<SelectTrigger aria-label={label} className="w-40 shrink-0">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

export function EmailDigestCard() {
	const queryClient = useQueryClient();
	const { data: digest } = useQuery(emailDigestQueryOptions);
	const [saving, setSaving] = useState(false);

	const change = async (changes: Partial<EmailDigest>) => {
		if (!digest) return;
		setSaving(true);
		try {
			queryClient.setQueryData(
				emailDigestQueryOptions.queryKey,
				await updateEmailDigest({
					...digest,
					...changes,
					timeZone: browserTimeZone(),
				}),
			);
		} catch (e) {
			toastError(e);
		} finally {
			setSaving(false);
		}
	};

	const disabled = !digest || saving;
	const frequency = digest?.frequency ?? "immediately";

	return (
		<SettingsSection
			title="Email delivery"
			description="Get one email per event, or a summary once a day or week."
			className="space-y-3"
		>
			<Choice
				label="Send notification emails"
				items={FREQUENCIES}
				value={frequency}
				disabled={disabled}
				onChange={(next) => change({ frequency: next as Frequency })}
			/>
			{digest && frequency !== "immediately" && (
				<>
					{frequency === "weekly" && (
						<Choice
							label="Day"
							items={WEEKDAYS}
							value={String(digest.weekday)}
							disabled={disabled}
							onChange={(next) => change({ weekday: Number(next) })}
						/>
					)}
					<Choice
						label="Time"
						items={HOURS}
						value={String(digest.hour)}
						disabled={disabled}
						onChange={(next) => change({ hour: Number(next) })}
					/>
					<div className="flex items-center justify-between gap-4 text-sm">
						<span aria-hidden="true">Send mentions right away</span>
						<Switch
							aria-label="Send mentions right away"
							checked={digest.mentionsImmediate}
							disabled={disabled}
							onCheckedChange={(mentionsImmediate) =>
								change({ mentionsImmediate })
							}
						/>
					</div>
					<p className="text-xs text-muted-foreground">
						Times are in {digest.timeZone ?? browserTimeZone()}. A digest lists
						what you haven't read yet, one email per project.
					</p>
				</>
			)}
		</SettingsSection>
	);
}
