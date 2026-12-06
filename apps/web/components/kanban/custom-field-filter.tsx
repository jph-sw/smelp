import type { ProjectMember } from "@smelp/db";
import { NO_FIELD_VALUE } from "#/lib/board-filters";
import type { CustomField } from "#/lib/data/custom-field";
import { cn } from "#/lib/utils";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";

/** Fields the board can filter by: one or more options, a person or a box. */
export const isFilterableField = (field: Pick<CustomField, "type">) =>
	field.type === "select" ||
	field.type === "multi_select" ||
	field.type === "person" ||
	field.type === "checkbox";

/**
 * Picks the options or people of a select, multi select or person field that
 * an item's value may hold, or none at all. Any of them matches.
 */
export function CustomFieldFilter({
	field,
	members,
	value,
	onChange,
	className,
}: {
	field: CustomField;
	members: ProjectMember[];
	value: string[] | undefined;
	onChange: (value: string[] | undefined) => void;
	className?: string;
}) {
	const choices =
		field.type === "person"
			? [...members]
					.sort((a, b) => a.displayName.localeCompare(b.displayName))
					.map((member) => ({
						value: member.userId,
						label: member.displayName,
					}))
			: field.options.map((option) => ({
					value: option.id,
					label: option.name,
				}));
	const items = [
		{ value: NO_FIELD_VALUE, label: `No ${field.name}` },
		...choices,
	];
	const labelOf = (id: string) =>
		items.find((item) => item.value === id)?.label ??
		(field.type === "person" ? "Former member" : "Removed option");
	const selected = value ?? [];
	const any = `Any ${field.name}`;
	const summary =
		selected.length === 0
			? any
			: selected.length === 1
				? labelOf(selected[0] ?? "")
				: `${labelOf(selected[0] ?? "")} and ${selected.length - 1} more`;

	return (
		<Select
			multiple
			modal={false}
			presentation="auto"
			items={items}
			value={selected}
			onValueChange={(next) => onChange(next.length > 0 ? next : undefined)}
			itemToLabel={labelOf}
		>
			<SelectTrigger
				aria-label={`${field.name}: ${summary}`}
				data-active={selected.length > 0 || undefined}
				className={cn("px-2.5 font-normal", className)}
			>
				<span className="min-w-0 flex-1 truncate text-start">
					<span className="sr-only">{field.name}: </span>
					<SelectValue maxLabels={1} className="data-placeholder:text-current">
						{(state) => state.label || any}
					</SelectValue>
				</span>
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value} label={item.label}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
