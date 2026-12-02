import { ORPCError } from "@orpc/client";
import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import {
	type ErrorComponentProps,
	Link,
	useRouter,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { Button } from "#/components/ui/button";
import { usePageTitle } from "#/hooks/use-page-title";

export function ErrorPage({ error }: ErrorComponentProps) {
	const router = useRouter();
	const queryErrorResetBoundary = useQueryErrorResetBoundary();
	// Clear the failed queries so the retry refetches them instead of rethrowing the cached error.
	useEffect(() => {
		queryErrorResetBoundary.reset();
	}, [queryErrorResetBoundary]);
	const title =
		error instanceof ORPCError ? orpcErrorTitle(error) : "Something went wrong";
	usePageTitle(title);
	const description =
		error instanceof ORPCError
			? orpcErrorDescription(error)
			: "An unexpected error occurred. Please try again.";
	// The API answers anyone without a session this way, whether or not the page exists.
	const needsSignIn =
		error instanceof ORPCError && error.code === "UNAUTHORIZED";

	return (
		<main className="flex min-h-screen flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
			<h1 className="text-sm font-medium">{title}</h1>
			<p className="max-w-sm text-xs text-muted-foreground">{description}</p>
			<div className="flex gap-2">
				{needsSignIn ? (
					<Button
						variant="outline"
						render={
							<Link
								to="/signin"
								search={{
									redirect: window.location.pathname + window.location.search,
								}}
							/>
						}
					>
						Sign in
					</Button>
				) : (
					<Button variant="outline" onClick={() => router.invalidate()}>
						Try again
					</Button>
				)}
				<Button onClick={() => window.location.assign("/")}>Go home</Button>
			</div>
		</main>
	);
}

function orpcErrorTitle(error: ORPCError<string, unknown>) {
	switch (error.code) {
		case "NOT_FOUND":
			return "Not found";
		case "UNAUTHORIZED":
			return "Sign in to see this";
		case "FORBIDDEN":
			return "Access denied";
		default:
			return "Something went wrong";
	}
}

function orpcErrorDescription(error: ORPCError<string, unknown>) {
	switch (error.code) {
		case "NOT_FOUND":
			return "The resource you're looking for doesn't exist or was removed.";
		case "UNAUTHORIZED":
			return "This page is only for members of its workspace.";
		case "FORBIDDEN":
			return "You don't have permission to view this.";
		default:
			return "An unexpected error occurred. Please try again.";
	}
}
