import {
	SelectContent as SelectContentPrimitive,
	SelectEmpty as SelectEmptyPrimitive,
	SelectGroup,
	SelectGroupLabel,
	SelectInput as SelectInputPrimitive,
	SelectItemIcon,
	SelectItemIndicator,
	SelectItem as SelectItemPrimitive,
	SelectItemText,
	SelectList,
	Select as SelectPrimitive,
	SelectSeparator,
	SelectTrigger as SelectTriggerPrimitive,
	SelectValue,
} from "@ui-sdk/react/select";
import type * as React from "react";

import { cn } from "#/lib/utils";

function Select<T = string, Multiple extends boolean | undefined = false>(
	props: React.ComponentProps<typeof SelectPrimitive<T, Multiple>>,
) {
	return <SelectPrimitive<T, Multiple> {...props} />;
}

function SelectTrigger({
	className,
	...props
}: React.ComponentProps<typeof SelectTriggerPrimitive>) {
	return (
		<SelectTriggerPrimitive
			className={cn("justify-between gap-2", className)}
			{...props}
		/>
	);
}

function SelectContent(
	props: React.ComponentProps<typeof SelectContentPrimitive>,
) {
	return <SelectContentPrimitive sideOffset={4} {...props} />;
}

function SelectItem({
	children,
	...props
}: Omit<React.ComponentProps<typeof SelectItemPrimitive>, "children"> & {
	children?: React.ReactNode;
}) {
	return (
		<SelectItemPrimitive {...props}>
			{children}
			<SelectItemIndicator />
		</SelectItemPrimitive>
	);
}

function SelectInput({
	className,
	...props
}: React.ComponentProps<typeof SelectInputPrimitive>) {
	return (
		<SelectInputPrimitive
			className={cn(
				"h-8 w-full min-w-0 border-0 bg-transparent px-0 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none",
				className,
			)}
			{...props}
		/>
	);
}

function SelectEmpty({
	className,
	...props
}: React.ComponentProps<typeof SelectEmptyPrimitive>) {
	return (
		<SelectEmptyPrimitive
			className={cn(
				"p-2 text-xs text-muted-foreground empty:hidden",
				className,
			)}
			{...props}
		/>
	);
}

// ui-sdk copies the chosen item's icon only once the list has rendered, so the
// trigger takes the icon from the caller and shows it from the first paint.
function SelectValueWithIcon({ icon }: { icon?: React.ReactNode }) {
	if (!icon) return <SelectValue />;
	return (
		<span className="flex min-w-0 items-center gap-2">
			{icon}
			<SelectValue />
		</span>
	);
}

export {
	Select,
	SelectContent,
	SelectEmpty,
	SelectGroup,
	SelectGroupLabel,
	SelectInput,
	SelectItem,
	SelectItemIcon,
	SelectItemText,
	SelectList,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
	SelectValueWithIcon,
};
