import { ArrowUpRight01Icon, Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { CustomFieldValue, ProjectMember } from "@smelp/db";
import { useEffect, useRef } from "react";
import { useDebouncedSave } from "#/hooks/use-debounced-save";
import type { CustomField } from "#/lib/data/custom-field";
import { cn } from "#/lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";
import { AssigneeSelect } from "./assignee-select";
import {
	PropertyGroup,
	PropertyRow,
	QUIET_TRIGGER,
	REVEAL_ON_ROW_HOVER,
} from "./property-group";

const NONE = "__none__";
const EMPTY = "Empty";

// Inputs that read as text until you point at them, like the sidebar's selects.
const QUIET_INPUT =
	"h-8 border-transparent bg-transparent px-2 shadow-none hover:bg-accent disabled:opacity-100 dark:bg-transparent";

/**
 * "quiet" sits in the work item sidebar: it reads as text and saves when you
 * leave a field. "form" sits in the New work item dialog: a bordered control
 * that reports every change.
 */
type Variant = "quiet" | "form";

type ControlProps = {
	field: CustomField;
	value: CustomFieldValue | null;
	members: ProjectMember[];
	disabled?: boolean;
	variant: Variant;
	onChange: (value: CustomFieldValue | null) => void;
};

const textOf = (value: CustomFieldValue | null) =>
	value === null || typeof value === "boolean" || Array.isArray(value)
		? ""
		: String(value);

function TextControl({
	field,
	value,
	disabled,
	variant,
	onChange,
}: ControlProps) {
	const kind = field.type;
	const current = textOf(value);
	const toValue = (text: string): CustomFieldValue | null | undefined => {
		const trimmed = text.trim();
		if (trimmed === "") return null;
		if (kind !== "number") return trimmed;
		const number = Number(trimmed);
		return Number.isFinite(number) ? number : undefined;
	};
	return (
		<>
			<Input
				key={variant === "quiet" ? current : undefined}
				type={kind === "number" ? "number" : kind === "url" ? "url" : "text"}
				inputMode={kind === "number" ? "decimal" : undefined}
				step={kind === "number" ? "any" : undefined}
				aria-label={field.name}
				placeholder={variant === "quiet" ? EMPTY : undefined}
				defaultValue={current}
				disabled={disabled}
				maxLength={kind === "url" ? 2000 : 1000}
				className={cn(
					variant === "quiet" &&
						cn(
							QUIET_INPUT,
							"min-w-0 flex-1 truncate placeholder:text-muted-foreground",
						),
					kind === "number" &&
						"[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
				)}
				onChange={(event) => {
					if (variant !== "form") return;
					const next = toValue(event.currentTarget.value);
					onChange(next === undefined ? null : next);
				}}
				onBlur={(event) => {
					if (variant !== "quiet") return;
					const input = event.currentTarget;
					const next = toValue(input.value);
					if (next === undefined) {
						input.value = current;
						return;
					}
					if (next !== value) onChange(next);
				}}
				onKeyDown={(event) => {
					if (variant !== "quiet") return;
					if (event.key === "Escape") {
						event.currentTarget.value = current;
						event.currentTarget.blur();
					}
					if (event.key === "Enter") event.currentTarget.blur();
				}}
			/>
			{kind === "url" && variant === "quiet" && current && (
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={`Open ${field.name}`}
					className={cn("text-muted-foreground", REVEAL_ON_ROW_HOVER)}
					render={
						<a href={current} target="_blank" rel="noopener noreferrer" />
					}
				>
					<HugeiconsIcon icon={ArrowUpRight01Icon} />
				</Button>
			)}
		</>
	);
}

function DateControl({
	field,
	value,
	disabled,
	variant,
	onChange,
}: ControlProps) {
	const ref = useRef<HTMLInputElement>(null);
	const current = typeof value === "string" ? value : "";
	// A date input changes with every digit typed, so the sidebar waits, and
	// flushes when you leave so a picked date isn't lost.
	const { schedule, flush, cancel } = useDebouncedSave(
		(next: string | null) => {
			if (next !== (value ?? null)) onChange(next);
		},
	);
	useEffect(() => {
		if (ref.current && document.activeElement !== ref.current) {
			ref.current.value = current;
		}
	}, [current]);
	const quiet = variant === "quiet";

	return (
		<>
			<Input
				ref={ref}
				type="date"
				aria-label={field.name}
				defaultValue={current}
				disabled={disabled}
				min="1970-01-01"
				max="2100-12-31"
				className={cn(
					quiet &&
						cn(
							QUIET_INPUT,
							"w-auto min-w-0 [&::-webkit-calendar-picker-indicator]:opacity-0 hover:[&::-webkit-calendar-picker-indicator]:opacity-60 focus-visible:[&::-webkit-calendar-picker-indicator]:opacity-60",
						),
					!current && "text-muted-foreground",
				)}
				onChange={(event) => {
					const input = event.currentTarget;
					if (!quiet) {
						onChange(input.validity.badInput ? null : input.value || null);
						return;
					}
					if (input.validity.badInput) cancel();
					else schedule(input.value || null);
				}}
				onBlur={(event) => {
					if (!quiet) return;
					flush();
					if (event.currentTarget.validity.badInput) {
						event.currentTarget.value = current;
					}
				}}
				onKeyDown={(event) => {
					if (quiet && event.key === "Enter") event.currentTarget.blur();
				}}
			/>
			{quiet && current && !disabled && (
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={`Clear ${field.name}`}
					className={cn("ml-auto text-muted-foreground", REVEAL_ON_ROW_HOVER)}
					onClick={() => onChange(null)}
				>
					<HugeiconsIcon icon={Cancel01Icon} />
				</Button>
			)}
		</>
	);
}

function SelectControl({
	field,
	value,
	disabled,
	variant,
	onChange,
}: ControlProps) {
	const current = typeof value === "string" ? value : NONE;
	const items = [
		{ label: variant === "quiet" ? EMPTY : "None", value: NONE },
		...field.options.map((option) => ({
			label: option.name,
			value: option.id,
		})),
	];
	return (
		<Select
			items={items}
			value={current}
			disabled={disabled}
			modal={false}
			onValueChange={(next) =>
				next != null && onChange(next === NONE ? null : next)
			}
		>
			<SelectTrigger
				aria-label={field.name}
				className={cn(
					variant === "quiet" ? cn(QUIET_TRIGGER, "h-8") : "w-full",
					current === NONE && "text-muted-foreground",
				)}
			>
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
	);
}

function MultiSelectControl({
	field,
	value,
	disabled,
	variant,
	onChange,
}: ControlProps) {
	const picked = Array.isArray(value) ? value : [];
	const nameOf = (id: string) =>
		field.options.find((option) => option.id === id)?.name ?? "Removed option";
	const shown = picked.map(nameOf).join(", ");
	return (
		<Select
			multiple
			modal={false}
			items={field.options.map((option) => ({
				label: option.name,
				value: option.id,
			}))}
			value={picked}
			disabled={disabled}
			itemToLabel={nameOf}
			onValueChange={(next) => {
				// Kept in the field's option order, as the API stores it.
				const chosen = new Set(next);
				const ordered = field.options
					.filter((option) => chosen.has(option.id))
					.map((option) => option.id);
				onChange(ordered.length > 0 ? ordered : null);
			}}
		>
			<SelectTrigger
				aria-label={`${field.name}: ${shown || EMPTY}`}
				className={cn(
					variant === "quiet"
						? cn(QUIET_TRIGGER, "h-auto min-h-8 py-1")
						: "w-full",
					"justify-start",
					picked.length === 0 && "text-muted-foreground",
				)}
			>
				<span className="min-w-0 flex-1 truncate text-start">
					{shown || (variant === "quiet" ? EMPTY : "None")}
				</span>
			</SelectTrigger>
			<SelectContent>
				{field.options.map((option) => (
					<SelectItem key={option.id} value={option.id} label={option.name}>
						{option.name}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function CheckboxControl({
	field,
	value,
	disabled,
	variant,
	onChange,
}: ControlProps) {
	return (
		<span
			className={cn(
				"flex h-8 items-center",
				variant === "quiet" && "px-2",
				value !== true && "text-muted-foreground",
			)}
		>
			<Checkbox
				aria-label={field.name}
				checked={value === true}
				disabled={disabled}
				onCheckedChange={(checked) => onChange(checked === true)}
			/>
		</span>
	);
}

/** The control for one custom field, chosen by its type. */
export function CustomFieldControl(props: ControlProps) {
	switch (props.field.type) {
		case "text":
		case "number":
		case "url":
			return <TextControl {...props} />;
		case "date":
			return <DateControl {...props} />;
		case "select":
			return <SelectControl {...props} />;
		case "multi_select":
			return <MultiSelectControl {...props} />;
		case "checkbox":
			return <CheckboxControl {...props} />;
		case "person": {
			const { field, value, members, disabled, variant, onChange } = props;
			const person = typeof value === "string" ? value : null;
			return (
				<AssigneeSelect
					label={field.name}
					noneLabel={variant === "quiet" ? EMPTY : "Nobody"}
					value={person}
					members={members}
					disabled={disabled}
					className={cn(
						variant === "quiet" ? cn(QUIET_TRIGGER, "h-8 flex-1") : "w-full",
						!person && "text-muted-foreground",
					)}
					onChange={onChange}
				/>
			);
		}
	}
}

/** The work item sidebar's "Fields" group: one row per project field. */
export function CustomFieldsGroup({
	fields,
	values,
	members,
	disabled,
	onChange,
}: {
	fields: CustomField[];
	values: Record<string, CustomFieldValue>;
	members: ProjectMember[];
	disabled: boolean;
	onChange: (fieldId: string, value: CustomFieldValue | null) => void;
}) {
	if (fields.length === 0) return null;
	return (
		<PropertyGroup title="Fields">
			{fields.map((field) => (
				<PropertyRow key={field.id} label={field.name}>
					<CustomFieldControl
						field={field}
						value={values[field.id] ?? null}
						members={members}
						disabled={disabled}
						variant="quiet"
						onChange={(value) => onChange(field.id, value)}
					/>
				</PropertyRow>
			))}
		</PropertyGroup>
	);
}
