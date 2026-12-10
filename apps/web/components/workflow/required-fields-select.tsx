import type { RequiredField, tables } from "@smelp/db";
import {
	REQUIRED_FIELD_LABELS,
	REQUIRED_FIELDS,
	requiredFieldsOf,
} from "#/lib/required-fields";
import { cn } from "#/lib/utils";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectItemText,
	SelectList,
	SelectTrigger,
} from "../ui/select";

const ITEMS = REQUIRED_FIELDS.map((field) => ({
	value: field,
	label: REQUIRED_FIELD_LABELS[field],
}));

// What a work item must have before it can enter the state, picked in the
// project's state settings. Nothing picked asks for nothing.
export function RequiredFieldsSelect({
	state,
	className,
	onChange,
}: {
	state: tables["state"];
	className?: string;
	onChange: (requiredFields: RequiredField[]) => void;
}) {
	const value = requiredFieldsOf(state);
	const summary = value.map((field) => REQUIRED_FIELD_LABELS[field]).join(", ");

	return (
		<Select
			multiple
			modal={false}
			presentation="auto"
			items={ITEMS}
			value={value}
			onValueChange={(next) => onChange(next as RequiredField[])}
			itemToLabel={(field) => REQUIRED_FIELD_LABELS[field as RequiredField]}
		>
			<SelectTrigger
				aria-label={`${state.name} required to enter: ${summary || "Nothing"}`}
				title="What a work item must have before it can move into this state"
				className={cn("h-auto min-h-8 w-44 justify-start py-1", className)}
			>
				{value.length > 0 ? (
					<span className="min-w-0 truncate">Requires {summary}</span>
				) : (
					<span className="text-muted-foreground">Required to enter</span>
				)}
			</SelectTrigger>
			<SelectContent className="w-56">
				<SelectList>
					{ITEMS.map((item) => (
						<SelectItem key={item.value} value={item.value} label={item.label}>
							<SelectItemText className="min-w-0 flex-1 truncate" />
						</SelectItem>
					))}
				</SelectList>
			</SelectContent>
		</Select>
	);
}
