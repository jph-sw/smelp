import type { QueryClient } from "@tanstack/react-query";

// Drops everything cached for a workspace and its projects after the viewer's
// access to it changed, so the next visit loads it with the new access instead
// of the old. Call it only once nothing on screen reads these queries: removing
// a query a mounted component still uses makes that component fetch it again.
export function forgetWorkspace(queryClient: QueryClient, workspaceId: string) {
	const projects =
		queryClient.getQueryData<{ id: string }[]>(["projects", workspaceId]) ?? [];
	const ids = new Set([workspaceId, ...projects.map((project) => project.id)]);
	queryClient.removeQueries({
		predicate: ({ queryKey }) =>
			typeof queryKey[1] === "string" && ids.has(queryKey[1]),
	});
}
