import { Loading03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "#/lib/utils";

// Decorative, so a busy button keeps its own name. Announce loading next to it when nothing else does.
function Spinner({
	className,
	...props
}: Omit<React.ComponentProps<"svg">, "strokeWidth">) {
	return (
		<HugeiconsIcon
			icon={Loading03Icon}
			strokeWidth={2}
			data-slot="spinner"
			aria-hidden="true"
			className={cn(
				"size-4 animate-spin motion-reduce:animate-none",
				className,
			)}
			{...props}
		/>
	);
}

export { Spinner };
