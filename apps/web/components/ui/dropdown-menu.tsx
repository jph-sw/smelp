import {
	MenuCheckboxItem,
	MenuContent,
	MenuGroup,
	MenuGroupLabel,
	MenuItem,
	MenuItemIndicator,
	Menu as MenuPrimitive,
	MenuRadioGroup,
	MenuRadioItem,
	MenuSeparator,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
	MenuTrigger,
} from "@ui-sdk/react/menu";
import type * as React from "react";

function DropdownMenu(props: React.ComponentProps<typeof MenuPrimitive>) {
	return <MenuPrimitive {...props} />;
}

function DropdownMenuContent(props: React.ComponentProps<typeof MenuContent>) {
	return <MenuContent sideOffset={4} {...props} />;
}

function DropdownMenuRadioItem({
	children,
	...props
}: Omit<React.ComponentProps<typeof MenuRadioItem>, "children"> & {
	children?: React.ReactNode;
}) {
	return (
		<MenuRadioItem {...props}>
			{children}
			<MenuItemIndicator />
		</MenuRadioItem>
	);
}

function DropdownMenuCheckboxItem({
	children,
	...props
}: Omit<React.ComponentProps<typeof MenuCheckboxItem>, "children"> & {
	children?: React.ReactNode;
}) {
	return (
		<MenuCheckboxItem {...props}>
			{children}
			<MenuItemIndicator />
		</MenuCheckboxItem>
	);
}

export {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuRadioItem,
	MenuGroup as DropdownMenuGroup,
	MenuGroupLabel as DropdownMenuLabel,
	MenuItem as DropdownMenuItem,
	MenuRadioGroup as DropdownMenuRadioGroup,
	MenuSeparator as DropdownMenuSeparator,
	MenuSub as DropdownMenuSub,
	MenuSubContent as DropdownMenuSubContent,
	MenuSubTrigger as DropdownMenuSubTrigger,
	MenuTrigger as DropdownMenuTrigger,
};
