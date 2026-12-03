import { ORPCError } from "@orpc/client";
import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { NotFoundPage } from "#/components/not-found-page";
import { RoutePending } from "#/components/route-pending";
import { routeTree } from "./routeTree.gen";

// A request the server refused as invalid, like a search filter it can't use,
// is refused the same way every time, so it isn't retried.
export const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			retry: (failures, error) =>
				!(error instanceof ORPCError && error.code === "BAD_REQUEST") &&
				failures < 3,
		},
	},
});

export const router = createRouter({
	routeTree,
	context: { queryClient, user: null },
	defaultPreload: "intent",
	defaultPendingComponent: RoutePending,
	defaultNotFoundComponent: NotFoundPage,
	defaultPendingMs: 300,
	defaultPendingMinMs: 200,
});

declare module "@tanstack/react-router" {
	interface Register {
		router: typeof router;
	}
}
