import {
	AvatarFallback as AvatarFallbackPrimitive,
	AvatarImage as AvatarImagePrimitive,
	Avatar as AvatarPrimitive,
} from "@ui-sdk/react/avatar";
import type * as React from "react";

import { cn } from "#/lib/utils";

const SIZE = { sm: "size-6 text-xs", default: "size-8 text-sm", lg: "size-10" };

/**
 * Hidden from screen readers and agents unless it gets a `label`. Most avatars
 * sit next to the person's name already; give one that stands alone a label.
 * The initials stay out of the name either way.
 */
function Avatar({
	className,
	size = "default",
	label,
	...props
}: React.ComponentProps<typeof AvatarPrimitive> & {
	size?: keyof typeof SIZE;
	label?: string;
}) {
	return (
		<AvatarPrimitive
			{...(label
				? { role: "img", "aria-label": label }
				: { "aria-hidden": true })}
			data-size={size}
			className={cn(
				"relative inline-flex shrink-0 overflow-hidden rounded-full",
				SIZE[size],
				className,
			)}
			{...props}
		/>
	);
}

function AvatarImage({
	className,
	...props
}: React.ComponentProps<typeof AvatarImagePrimitive>) {
	return (
		<AvatarImagePrimitive
			className={cn("size-full object-cover", className)}
			{...props}
		/>
	);
}

function AvatarFallback({
	className,
	...props
}: React.ComponentProps<typeof AvatarFallbackPrimitive>) {
	return (
		<AvatarFallbackPrimitive
			aria-hidden
			className={cn(
				"flex size-full items-center justify-center rounded-full bg-muted text-muted-foreground inset-ring inset-ring-foreground/10",
				className,
			)}
			{...props}
		/>
	);
}

export { Avatar, AvatarFallback, AvatarImage };
