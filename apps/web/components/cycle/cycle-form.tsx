import { useState } from "react";
import {
	addDays,
	daySpan,
	isDayInRange,
	MAX_CYCLE_DAYS,
	MAX_DAY,
	MIN_DAY,
} from "#/lib/day";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

export type CycleValues = {
	name: string;
	startDate: string;
	endDate: string;
	goal: string;
};

// Name, dates and goal of a cycle. The server has the final say on overlaps, so a
// refusal comes back through onSubmit as an error toast.
export function CycleForm({
	initial,
	submitLabel,
	isPending,
	onSubmit,
}: {
	initial?: CycleValues;
	submitLabel: string;
	isPending: boolean;
	onSubmit: (values: CycleValues) => void;
}) {
	const [name, setName] = useState(initial?.name ?? "");
	const [startDate, setStartDate] = useState(initial?.startDate ?? "");
	const [endDate, setEndDate] = useState(initial?.endDate ?? "");
	const [goal, setGoal] = useState(initial?.goal ?? "");

	const startHasValue = Boolean(startDate);
	const endHasValue = Boolean(endDate);
	const startOutOfRange = startHasValue && !isDayInRange(startDate);
	const endOutOfRange = endHasValue && !isDayInRange(endDate);
	const bothInRange =
		startHasValue && endHasValue && !startOutOfRange && !endOutOfRange;
	const endsBeforeStart = bothInRange && endDate < startDate;
	const exceedsMaxSpan =
		bothInRange &&
		!endsBeforeStart &&
		daySpan(startDate, endDate) > MAX_CYCLE_DAYS;

	const dateError =
		startOutOfRange || endOutOfRange
			? "Use dates between 1970 and 2100."
			: endsBeforeStart
				? "The cycle can't end before it starts."
				: exceedsMaxSpan
					? `A cycle can't be longer than ${MAX_CYCLE_DAYS} days.`
					: null;

	const endMin = startHasValue && !startOutOfRange ? startDate : MIN_DAY;
	const maxBySpan =
		startHasValue && !startOutOfRange
			? addDays(startDate, MAX_CYCLE_DAYS - 1)
			: MAX_DAY;
	const endMax = maxBySpan < MAX_DAY ? maxBySpan : MAX_DAY;
	const endInvalid = endOutOfRange || endsBeforeStart || exceedsMaxSpan;
	const isComplete = Boolean(name.trim() && startDate && endDate);

	return (
		<form
			noValidate
			className="flex flex-col gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				if (isComplete && !dateError) {
					onSubmit({
						name: name.trim(),
						startDate,
						endDate,
						goal: goal.trim(),
					});
				}
			}}
		>
			<label className="flex flex-col gap-1 text-xs text-muted-foreground">
				Name
				<Input
					value={name}
					maxLength={64}
					placeholder="Sprint 12"
					onChange={(event) => setName(event.target.value)}
				/>
			</label>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
				<label className="flex flex-col gap-1 text-xs text-muted-foreground">
					Start
					<Input
						type="date"
						value={startDate}
						min={MIN_DAY}
						max={MAX_DAY}
						aria-invalid={startOutOfRange || undefined}
						onChange={(event) => setStartDate(event.target.value)}
					/>
				</label>
				<label className="flex flex-col gap-1 text-xs text-muted-foreground">
					End
					<Input
						type="date"
						value={endDate}
						min={endMin}
						max={endMax}
						aria-invalid={endInvalid || undefined}
						onChange={(event) => setEndDate(event.target.value)}
					/>
				</label>
			</div>
			<label className="flex flex-col gap-1 text-xs text-muted-foreground">
				Goal (optional)
				<Textarea
					value={goal}
					maxLength={500}
					placeholder="Why this cycle is worth doing"
					onChange={(event) => setGoal(event.target.value)}
				/>
			</label>
			{dateError && (
				<p role="alert" className="text-xs text-destructive">
					{dateError}
				</p>
			)}
			<Button
				type="submit"
				className="self-start"
				disabled={!isComplete || Boolean(dateError) || isPending}
			>
				{submitLabel}
			</Button>
		</form>
	);
}
