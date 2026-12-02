import { Link } from "@tanstack/react-router";
import { Button } from "#/components/ui/button";
import { usePageTitle } from "#/hooks/use-page-title";

export function NotFoundPage() {
	usePageTitle("Page not found");

	return (
		<div className="flex min-h-full flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
			<h1 className="text-sm font-medium">Page not found</h1>
			<p className="max-w-sm text-xs text-muted-foreground">
				There's nothing at this address. Check the link, or go back home.
			</p>
			<Button render={<Link to="/" />}>Go home</Button>
		</div>
	);
}
