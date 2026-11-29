import type { ReactNode } from "react";
import { cn } from "#/lib/utils";

/** One titled block of the work item sidebar, ruled off from the one above. */
export function PropertyGroup({
	title,
	className,
	children,
}: {
	title: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<section
			aria-label={title}
			className={cn(
				"flex flex-col border-t py-3.5 first:border-t-0 lg:px-4",
				className,
			)}
		>
			<h2 className="mb-1.5 text-[0.6875rem] font-semibold uppercase tracking-[0.07em] text-muted-foreground/80">
				{title}
			</h2>
			{children}
		</section>
	);
}

/** A label and its value. Secondary controls in it show on hover via `group-hover/row`. */
export function PropertyRow({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<div className="group/row grid min-h-8 grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-1">
			<span className="truncate text-muted-foreground">{label}</span>
			<div className="flex min-w-0 items-center gap-1">{children}</div>
		</div>
	);
}

/** Shows a row's secondary control on hover or focus, and always on touch screens. */
export const REVEAL_ON_ROW_HOVER =
	"opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100";

/**
 * A select or combobox trigger that reads as plain text until you point at it:
 * no border, and its chevron shows only on hover, focus or while it's open.
 */
export const QUIET_TRIGGER =
	"w-full min-w-0 border-transparent bg-transparent px-2 font-normal shadow-none hover:border-transparent hover:bg-accent aria-expanded:bg-accent disabled:opacity-100 disabled:after:hidden after:opacity-0 after:transition-opacity hover:after:opacity-60 focus-visible:after:opacity-60 aria-expanded:after:opacity-60 pointer-coarse:after:opacity-60";
