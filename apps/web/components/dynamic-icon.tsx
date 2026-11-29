// this was written with the help of ai
import { HugeiconsIcon } from "@hugeicons/react";
import type * as React from "react";
import { useIcon } from "#/lib/icon-collection";

type DynamicIconProps = {
	name?: string | null;
} & Omit<React.ComponentProps<typeof HugeiconsIcon>, "icon">;

export function DynamicIcon({ name, ...props }: DynamicIconProps) {
	if (!name) return null; // nothing selected yet
	return <NamedIcon name={name} {...props} />;
}

function NamedIcon({
	name,
	...props
}: { name: string } & Omit<DynamicIconProps, "name">) {
	const icon = useIcon(name);
	if (icon === undefined) {
		// Holds the space, so the layout doesn't shift when the icon arrives.
		const size = props.size ?? 24;
		return (
			<span
				aria-hidden
				className={props.className}
				style={{ display: "inline-block", width: size, height: size }}
			/>
		);
	}
	if (!icon) return null; // stale/unknown name
	return <HugeiconsIcon icon={icon} {...props} />;
}
