import type { Label } from "#/lib/data/label";
import { cn } from "#/lib/utils";
import { LabelsContent, labelListItems } from "../issue/label-select";
import { LabelDot } from "../label/label-chips";
import { Select, SelectTrigger, SelectValue } from "../ui/select";

export function LabelFilter({
	value,
	labels,
	onChange,
	className,
}: {
	value: string[] | undefined;
	labels: Label[];
	onChange: (value: string[] | undefined) => void;
	className?: string;
}) {
	const labelById = new Map(labels.map((label) => [label.id, label]));
	const labelOf = (id: string) => labelById.get(id)?.name ?? "Deleted label";
	const selected = value ?? [];
	const summary =
		selected.length === 0
			? "Any label"
			: selected.length === 1
				? labelOf(selected[0])
				: `${labelOf(selected[0])} and ${selected.length - 1} more`;

	return (
		<Select
			multiple
			modal={false}
			presentation="auto"
			items={labelListItems(labels)}
			value={selected}
			onValueChange={(next) => onChange(next.length > 0 ? next : undefined)}
			itemToLabel={labelOf}
		>
			<SelectTrigger
				aria-label={`Label: ${summary}`}
				data-active={selected.length > 0 || undefined}
				className={cn("px-2.5 font-normal", className)}
			>
				{selected.length > 0 && (
					<span aria-hidden className="flex shrink-0 -space-x-0.5">
						{selected.slice(0, 3).map((id) => (
							<LabelDot
								key={id}
								color={labelById.get(id)?.color ?? "transparent"}
								className="size-2.5 ring-background ring-2"
							/>
						))}
					</span>
				)}
				<span className="min-w-0 flex-1 truncate text-start">
					<span className="sr-only">Label: </span>
					<SelectValue maxLabels={1} className="data-placeholder:text-current">
						{(state) => state.label || "Any label"}
					</SelectValue>
				</span>
			</SelectTrigger>
			<LabelsContent labels={labels} />
		</Select>
	);
}
