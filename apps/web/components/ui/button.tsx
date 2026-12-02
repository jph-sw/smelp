import { Button as ButtonPrimitive } from "@ui-sdk/react/button";
import { renderElement } from "@ui-sdk/react/primitive";
import type * as React from "react";

type Variant =
	| "default"
	| "outline"
	| "secondary"
	| "ghost"
	| "destructive"
	| "link";
type Size =
	| "default"
	| "xs"
	| "sm"
	| "lg"
	| "icon"
	| "icon-xs"
	| "icon-sm"
	| "icon-lg";

// ui-sdk's web.css styles "solid" and "destructive"; the rest are in styles.css.
const VARIANT: Record<Variant, string | undefined> = {
	default: "solid",
	outline: undefined,
	secondary: "secondary",
	ghost: "ghost",
	destructive: "destructive",
	link: "link",
};

type ButtonVariantProps = { variant?: Variant | null; size?: Size | null };

function buttonData({ variant, size }: ButtonVariantProps) {
	return {
		"data-variant": VARIANT[variant ?? "default"],
		"data-size": size && size !== "default" ? size : undefined,
	};
}

type ButtonProps = React.ComponentProps<typeof ButtonPrimitive> &
	ButtonVariantProps;

// A trigger rendered through <Button> passes its own data-slot, which the
// button part would replace with "button". Props on the render element win
// over the part's, so the trigger's slot goes back on through it.
function keepSlot(
	render: ButtonProps["render"],
	slot: string,
): ButtonProps["render"] {
	return (props, state) =>
		renderElement("button", { ...props, "data-slot": slot }, render, state);
}

function Button({
	variant = "default",
	size = "default",
	render,
	...props
}: ButtonProps) {
	const slot = (props as { "data-slot"?: string })["data-slot"];
	return (
		<ButtonPrimitive
			{...buttonData({ variant, size })}
			{...props}
			render={slot ? keepSlot(render, slot) : render}
		/>
	);
}

export { Button, type ButtonVariantProps, buttonData };
