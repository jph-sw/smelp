import { Spinner } from "./ui/spinner";

export function RoutePending() {
	return (
		<div
			role="status"
			className="flex h-full w-full items-center justify-center"
		>
			<Spinner className="size-6" />
			<span className="sr-only">Loading</span>
		</div>
	);
}
