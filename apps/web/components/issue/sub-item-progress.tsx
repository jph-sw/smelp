import { CheckListIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { SubItemProgress as Progress } from "@smelp/api";
import { cn } from "#/lib/utils";

/**
 * How many of an item's sub-items are done, as "2/5". Shows nothing for an
 * item without sub-items.
 */
export function SubItemProgress({
	progress,
	className,
}: {
	progress?: Progress | null;
	className?: string;
}) {
	if (!progress) return null;
	const { done, total } = progress;
	const label = `${done} of ${total} sub-items done`;
	return (
		<span
			title={label}
			className={cn(
				"inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums",
				className,
			)}
		>
			<span className="sr-only">{label}</span>
			<HugeiconsIcon
				icon={CheckListIcon}
				className="size-3.5 shrink-0"
				aria-hidden
			/>
			<span aria-hidden>
				{done}/{total}
			</span>
		</span>
	);
}
