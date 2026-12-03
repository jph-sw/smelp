import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { SelectController } from "@ui-sdk/react/select";
import type { Label } from "#/lib/data/label";
import { cn } from "#/lib/utils";
import { LabelChips, LabelDot, labelsOf } from "../label/label-chips";
import {
	Select,
	SelectContent,
	SelectEmpty,
	SelectInput,
	SelectItem,
	SelectItemIcon,
	SelectItemText,
	SelectList,
	SelectTrigger,
} from "../ui/select";

export function labelListItems(labels: Label[]) {
	return labels.map((label) => ({ value: label.id, label: label.name }));
}

export function LabelOption({ label }: { label: Label }) {
	return (
		<SelectItem value={label.id} label={label.name}>
			<SelectItemIcon className="inline-flex">
				<LabelDot color={label.color} className="size-2.5" />
			</SelectItemIcon>
			<SelectItemText className="min-w-0 flex-1 truncate" />
		</SelectItem>
	);
}

export function LabelsContent({ labels }: { labels: Label[] }) {
	const labelById = new Map(labels.map((label) => [label.id, label]));

	return (
		<SelectContent className="w-64 data-[presentation=sheet]:h-[70dvh] data-[presentation=sheet]:w-full">
			<div className="flex items-center gap-2 border-b px-2 pb-1">
				<HugeiconsIcon
					icon={Search01Icon}
					aria-hidden
					className="size-4 shrink-0 text-muted-foreground"
				/>
				<SelectInput aria-label="Search labels" placeholder="Search labels…" />
			</div>
			<SelectEmpty>No labels found.</SelectEmpty>
			<SelectList className="pt-1">
				{(state) =>
					(state.items as { value: string }[]).map((item) => {
						const label = labelById.get(item.value);
						return label ? <LabelOption key={label.id} label={label} /> : null;
					})
				}
			</SelectList>
		</SelectContent>
	);
}

export function LabelSelect({
	value,
	labels,
	disabled,
	className,
	controller,
	onChange,
}: {
	value: string[];
	labels: Label[];
	disabled?: boolean;
	className?: string;
	/** Opens the picker from elsewhere, like a shortcut. */
	controller?: SelectController<string, true>;
	onChange: (labelIds: string[]) => void;
}) {
	const selected = labelsOf(labels, value);
	const nameOf = (id: string) =>
		labels.find((label) => label.id === id)?.name ?? "Deleted label";

	return (
		<Select
			multiple
			modal={false}
			presentation="auto"
			disabled={disabled}
			items={labelListItems(labels)}
			value={selected.map((label) => label.id)}
			onValueChange={(next) => onChange(next)}
			itemToLabel={nameOf}
			controller={controller}
		>
			<SelectTrigger
				aria-label={
					selected.length > 0
						? `Labels: ${selected.map((label) => label.name).join(", ")}`
						: "Labels: No labels"
				}
				className={cn("h-auto min-h-8 justify-start py-1", className)}
			>
				{selected.length > 0 ? (
					<LabelChips
						labels={selected}
						max={Number.POSITIVE_INFINITY}
						className="py-0.5"
					/>
				) : (
					<span className="text-muted-foreground">
						<span className="sr-only">Labels: </span>No labels
					</span>
				)}
			</SelectTrigger>
			<LabelsContent labels={labels} />
		</Select>
	);
}
