import { afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { projectQueryOptions } from "#/lib/data/project";
import { act, cleanup, render, screen } from "#/test/dom";
import { ProjectHeader } from "./project-header";

afterEach(cleanup);

type Section = "items" | "cycles" | "modules" | "timeline" | "insights";

const TABS: Record<Section, string> = {
	items: "Work items",
	cycles: "Cycles",
	modules: "Modules",
	timeline: "Timeline",
	insights: "Insights",
};

async function renderAt(path: string) {
	const root = createRootRoute();
	const header = (section: Section) => () => (
		<ProjectHeader workspaceId="team" projectId="WEB" section={section} />
	);
	const sectionRoute = (routePath: string, section: Section) =>
		createRoute({
			getParentRoute: () => root,
			path: routePath,
			component: header(section),
		});
	const router = createRouter({
		routeTree: root.addChildren([
			sectionRoute("$id/projects/$projectId/", "items"),
			sectionRoute("$id/projects/$projectId/cycles/", "cycles"),
			sectionRoute("$id/projects/$projectId/cycles/$cycleId", "cycles"),
			sectionRoute("$id/projects/$projectId/modules/", "modules"),
			sectionRoute("$id/projects/$projectId/timeline", "timeline"),
			sectionRoute("$id/projects/$projectId/insights", "insights"),
		]),
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	await act(() => router.load());
	const queryClient = new QueryClient({
		defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
	});
	queryClient.setQueryData(projectQueryOptions({ projectId: "WEB" }).queryKey, {
		id: "WEB",
		name: "Web",
		icon: null,
	} as never);
	render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	await screen.findByText("Web");
}

const currentTabs = () =>
	Object.values(TABS).filter(
		(name) =>
			screen.getByRole("link", { name }).getAttribute("aria-current") ===
			"page",
	);

describe("ProjectHeader tabs", () => {
	test.each([
		["/team/projects/WEB", "Work items"],
		["/team/projects/WEB?view=list", "Work items"],
		["/team/projects/WEB/cycles", "Cycles"],
		["/team/projects/WEB/cycles/c1", "Cycles"],
		["/team/projects/WEB/modules", "Modules"],
		["/team/projects/WEB/timeline", "Timeline"],
		["/team/projects/WEB/insights", "Insights"],
	])("on %s only %s is current", async (path, tab) => {
		await renderAt(path);
		expect(currentTabs()).toEqual([tab]);
	});
});

describe("ProjectHeader project name", () => {
	test.each([
		"/team/projects/WEB",
		"/team/projects/WEB?view=list",
		"/team/projects/WEB/cycles",
		"/team/projects/WEB/cycles/c1",
		"/team/projects/WEB/modules",
		"/team/projects/WEB/timeline",
		"/team/projects/WEB/insights",
	])("on %s the project-name link is not current", async (path) => {
		await renderAt(path);
		expect(
			screen.getByRole("link", { name: "Web" }).hasAttribute("aria-current"),
		).toBe(false);
	});
});
