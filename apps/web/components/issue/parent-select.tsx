import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "#/lib/utils";
import {
	Select,
	SelectContent,
	SelectEmpty,
	SelectInput,
	SelectItem,
	SelectItemText,
	SelectList,
	SelectTrigger,
} from "../ui/select";
import { IssueTypeIcon } from "./issue-type-icon";

const NO_PARENT = "none";

export type ParentOption = {
	id: string;
	title: string;
	type: string;
	projectId: string;
};

export function ParentSelect({
	value,
	options,
	disabled,
	className,
	onChange,
}: {
	value: string | null;
	options: ParentOption[];
	disabled?: boolean;
	className?: string;
	onChange: (value: string | null) => void;
}) {
	const optionById = new Map(options.map((option) => [option.id, option]));
	const labelOf = (id: string) =>
		id === NO_PARENT ? "No parent" : (optionById.get(id)?.title ?? id);
	const selected = value === null ? undefined : optionById.get(value);
	const displayText =
		value === null
			? "No parent"
			: selected
				? `${value} ${selected.title}`
				: value;
	const items = [
		{ value: NO_PARENT, label: "No parent" },
		...options.map((option) => ({
			value: option.id,
			label: option.title,
			keywords: [option.id],
		})),
	];

	return (
		<Select
			modal={false}
			presentation="auto"
			disabled={disabled}
			items={items}
			value={value ?? NO_PARENT}
			onValueChange={(next) =>
				next != null && onChange(next === NO_PARENT ? null : next)
			}
			itemToLabel={labelOf}
		>
			<SelectTrigger
				aria-label={`Parent: ${displayText}`}
				className={cn("min-w-0", className)}
			>
				<span className="min-w-0 flex-1 truncate text-start">
					<span className="sr-only">Parent: </span>
					{value === null ? (
						"No parent"
					) : (
						<>
							<span className="text-muted-foreground">{value}</span>
							{selected && ` ${selected.title}`}
						</>
					)}
				</span>
			</SelectTrigger>
			<SelectContent className="w-80 data-[presentation=sheet]:h-[70dvh] data-[presentation=sheet]:w-full">
				<div className="flex items-center gap-2 border-b px-2 pb-1">
					<HugeiconsIcon
						icon={Search01Icon}
						aria-hidden
						className="size-4 shrink-0 text-muted-foreground"
					/>
					<SelectInput
						aria-label="Search for a parent"
						placeholder="Search work items…"
					/>
				</div>
				<SelectEmpty>No work items found.</SelectEmpty>
				<SelectList className="pt-1">
					{(state) =>
						(state.items as { value: string }[]).map((item) => {
							if (item.value === NO_PARENT) {
								return (
									<SelectItem
										key={NO_PARENT}
										value={NO_PARENT}
										label="No parent"
									>
										<SelectItemText className="min-w-0 flex-1 truncate" />
									</SelectItem>
								);
							}
							const option = optionById.get(item.value);
							return option ? (
								<SelectItem
									key={option.id}
									value={option.id}
									label={option.title}
								>
									<IssueTypeIcon
										type={option.type}
										projectId={option.projectId}
									/>
									<span className="shrink-0 text-muted-foreground">
										{option.id}
									</span>
									<SelectItemText className="min-w-0 flex-1 truncate" />
								</SelectItem>
							) : null;
						})
					}
				</SelectList>
			</SelectContent>
		</Select>
	);
}
