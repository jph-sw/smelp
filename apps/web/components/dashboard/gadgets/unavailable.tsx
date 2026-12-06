/** What a gadget shows when its project or cycle isn't there for this viewer. */
export function GadgetUnavailable({ message }: { message: string }) {
	return (
		<p role="status" className="text-sm text-muted-foreground">
			{message}
		</p>
	);
}
