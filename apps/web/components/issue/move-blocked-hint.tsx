// Says, next to a state someone can't move an item to, who can.
export function MoveBlockedHint({ hint }: { hint: string }) {
	return (
		<span className="ms-auto shrink-0 text-xs text-muted-foreground">
			{hint}
		</span>
	);
}
