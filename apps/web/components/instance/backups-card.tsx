import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Card, CardContent } from "#/components/ui/card";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import {
	type BackupSchedule,
	instanceBackupsQueryOptions,
	updateInstanceBackups,
} from "#/lib/data/instance";
import { toastError } from "#/lib/errors";

const FREQUENCIES: { label: string; value: BackupSchedule["frequency"] }[] = [
	{ label: "Off", value: "off" },
	{ label: "Every hour", value: "hourly" },
	{ label: "Every day", value: "daily" },
];

const HOURS = Array.from({ length: 24 }, (_, hour) => ({
	label: `${String(hour).padStart(2, "0")}:00`,
	value: String(hour),
}));

const KEEP = [1, 3, 7, 14, 24, 30, 48, 90];

const browserTimeZone = () =>
	Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const formatTime = (timestamp: number) =>
	new Intl.DateTimeFormat(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	}).format(timestamp);

function Choice({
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

export function BackupsCard() {
	const queryClient = useQueryClient();
	const {
		data: { schedule, last },
	} = useSuspenseQuery(instanceBackupsQueryOptions);
	const [saving, setSaving] = useState(false);

	const change = async (changes: Partial<BackupSchedule>) => {
		setSaving(true);
		try {
			queryClient.setQueryData(
				instanceBackupsQueryOptions.queryKey,
				await updateInstanceBackups({
					...schedule,
					...changes,
					// Choosing when sets the time zone to this browser's.
					timeZone:
						changes.keep === undefined ? browserTimeZone() : schedule.timeZone,
				}),
			);
		} catch (e) {
			toastError(e);
		} finally {
			setSaving(false);
		}
	};

	const keepItems = [...new Set([...KEEP, schedule.keep])]
		.sort((a, b) => a - b)
		.map((keep) => ({ label: String(keep), value: String(keep) }));

	return (
		<Card>
			<CardContent className="space-y-3">
				<div>
					<h2 className="text-sm font-semibold">Backups</h2>
					<p className="text-card-foreground/70">
						smelp backs up its database and attached files to the backups folder
						beside the database, and removes the oldest scheduled ones beyond
						the number to keep. Copy them to another disk too.
					</p>
				</div>
				<Choice
					label="Back up"
					items={FREQUENCIES}
					value={schedule.frequency}
					disabled={saving}
					onChange={(frequency) =>
						change({ frequency: frequency as BackupSchedule["frequency"] })
					}
				/>
				{schedule.frequency === "daily" && (
					<Choice
						label="Time"
						items={HOURS}
						value={String(schedule.hour)}
						disabled={saving}
						onChange={(hour) => change({ hour: Number(hour) })}
					/>
				)}
				{schedule.frequency !== "off" && (
					<Choice
						label="Backups to keep"
						items={keepItems}
						value={String(schedule.keep)}
						disabled={saving}
						onChange={(keep) => change({ keep: Number(keep) })}
					/>
				)}
				{schedule.frequency === "daily" && (
					<p className="text-xs text-muted-foreground">
						The time is in {schedule.timeZone}.
					</p>
				)}
				<p className="text-sm" role="status">
					{!last
						? "No backup has been taken yet."
						: last.ok
							? `Last backup ${formatTime(last.at)}: ${last.file}`
							: `Last backup failed ${formatTime(last.at)}: ${last.error}`}
				</p>
			</CardContent>
		</Card>
	);
}
