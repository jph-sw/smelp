import { BlockedIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { Blocker } from "@smelp/api";
import { cn } from "#/lib/utils";

/** "Blocked by ABC-1 (Title) and ABC-2 (Title)", for screen readers and the tooltip. */
export function blockedLabel(blockers: readonly Blocker[]) {
	const named = blockers.map(({ id, title }) => `${id} (${title})`);
	const list =
		named.length > 1
			? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`
			: named[0];
	return `Blocked by ${list}`;
}

/**
 * Marks an item that open work blocks, naming the first blocker. Shows nothing
 * when nothing blocks it.
 */
export function BlockedMarker({
	blockers = [],
	className,
}: {
	blockers?: readonly Blocker[];
	className?: string;
}) {
	const [first] = blockers;
	if (!first) return null;
	const label = blockedLabel(blockers);
	return (
		<span
			title={label}
			className={cn(
				"inline-flex min-w-0 shrink-0 items-center gap-1 text-xs font-medium text-destructive",
				className,
			)}
		>
			<span className="sr-only">{label}</span>
			<HugeiconsIcon
				icon={BlockedIcon}
				className="size-3.5 shrink-0"
				aria-hidden
			/>
			<span aria-hidden className="truncate">
				{first.id}
				{blockers.length > 1 && ` +${blockers.length - 1}`}
			</span>
		</span>
	);
}
