import { cn } from "#/lib/utils";

export function StateDot({
	color,
	title,
	className,
}: {
	color: string | undefined;
	title?: string;
	className?: string;
}) {
	return (
		<span
			className={cn(
				"inline-block size-3 shrink-0 rounded-full ring-1 ring-foreground/20",
				className,
			)}
			style={{ backgroundColor: color }}
			title={title}
		/>
	);
}
