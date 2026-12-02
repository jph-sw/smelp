import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
// ui-sdk's shared shortcuts stay inert when they load before the DOM exists.
import type { tables } from "@smelp/db";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { cyclesQueryOptions } from "#/lib/data/cycle";
import {
	issueActivityQueryOptions,
	issueQueryOptions,
	myIssuesQueryOptions,
} from "#/lib/data/issue";
import {
	act,
	cleanup,
	render,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/dom";
import type { Cycle } from "./cycle-parts";
import { CyclePlanner } from "./cycle-planner";

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
] as tables["state"][];

const item = (id: string, estimate: number | null, cycleId: string | null) =>
	({
		id,
		title: `Title of ${id}`,
		type: "task",
		state: "todo",
		priority: "none",
		assignee: null,
		dueDate: null,
		rank: id,
		cycleId,
		estimate,
		updatedAt: 0,
	}) as tables["issue"];

const completedCycle = (name: string, committed: number, completed: number) =>
	({
		id: name,
		projectId: "p1",
		name,
		startDate: "2026-01-01",
		endDate: "2026-01-10",
		goal: null,
		createdBy: null,
		createdAt: 0,
		status: "completed",
		progress: {
			total: 0,
			backlog: 0,
			unstarted: 0,
			started: 0,
			completed: 0,
			cancelled: 0,
			points: { total: 0, completed: 0 },
		},
		velocity: {
			committed: { items: 1, points: committed },
			completed: { items: 1, points: completed },
		},
	}) satisfies Cycle;

let server: tables["issue"][];
let cycles: Cycle[];
let updates: unknown[];
let failUpdates: boolean;
let gate: Promise<void> | undefined;
let queryClient: QueryClient;
let requested: string[];

beforeEach(() => {
	server = [item("WEB-1", 3, null), item("WEB-2", null, null)];
	cycles = [];
	updates = [];
	failUpdates = false;
	gate = undefined;
	requested = [];
	spyOn(globalThis, "fetch").mockImplementation((async (request: Request) => {
		const { pathname } = new URL(request.url);
		requested.push(pathname);
		const reply = (json: unknown, status = 200) =>
			new Response(JSON.stringify({ json }), {
				status,
				headers: { "content-type": "application/json" },
			});
		if (pathname === "/rpc/issue/update") {
			const { json } = await request.json();
			updates.push(json);
			await gate;
			if (failUpdates) return reply({ message: "Nope" }, 500);
			server = server.map((issue) =>
				issue.id === json.id ? { ...issue, cycleId: json.cycleId } : issue,
			);
			return reply(server.find((issue) => issue.id === json.id));
		}
		if (pathname === "/rpc/issues/find") return reply(server);
		if (pathname === "/rpc/cycles/find") return reply(cycles);
		return reply([]);
	}) as typeof fetch);
});

afterEach(() => {
	cleanup();
	(globalThis.fetch as unknown as { mockRestore: () => void }).mockRestore();
});

async function renderPlanner() {
	queryClient = new QueryClient({
		defaultOptions: { queries: { staleTime: Infinity, retry: false } },
	});
	queryClient.setQueryData(["issues", "p1"], server);
	queryClient.setQueryData(["states", "p1"], states);
	queryClient.setQueryData(
		cyclesQueryOptions({ projectId: "p1" }).queryKey,
		cycles,
	);
	const root = createRootRoute({
		component: () => (
			<CyclePlanner workspaceId="team" projectId="p1" cycleId="c1" />
		),
	});
	const router = createRouter({
		routeTree: root,
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	await screen.findByText("Title of WEB-1");
	return userEvent.setup();
}

const pane = (name: string) => screen.getByRole("list", { name });
const totals = () =>
	screen.getByText(/points?( ·|$)/, { selector: "p" }).textContent;

describe("CyclePlanner", () => {
	test("adding items moves them into the cycle and updates the total", async () => {
		const user = await renderPlanner();
		expect(
			screen.getByText("Nothing planned yet. Add work items from the backlog."),
		).toBeTruthy();

		await user.click(
			screen.getByRole("button", { name: "Add WEB-1 to cycle" }),
		);
		expect(within(pane("In this cycle")).getByText("WEB-1")).toBeTruthy();
		expect(within(pane("Backlog")).queryByText("WEB-1")).toBeNull();
		expect(totals()).toBe("3 points");

		await user.click(
			screen.getByRole("button", { name: "Add WEB-2 to cycle" }),
		);
		expect(totals()).toBe("3 points · 1 unestimated");
		expect(
			screen.getByText("Every open work item is already in a cycle."),
		).toBeTruthy();
		expect(updates).toEqual([
			{ id: "WEB-1", cycleId: "c1" },
			{ id: "WEB-2", cycleId: "c1" },
		]);
	});

	test("removing an item sends it back to the backlog", async () => {
		server = [item("WEB-1", 2, "c1")];
		const user = await renderPlanner();
		expect(totals()).toBe("2 points");

		await user.click(
			screen.getByRole("button", { name: "Remove WEB-1 from cycle" }),
		);
		expect(within(pane("Backlog")).getByText("WEB-1")).toBeTruthy();
		expect(totals()).toBe("0 points");
		expect(updates).toEqual([{ id: "WEB-1", cycleId: null }]);
	});

	test("the item and the total move before the server answers", async () => {
		const { promise, resolve } = Promise.withResolvers<void>();
		gate = promise;
		const user = await renderPlanner();
		await user.click(
			screen.getByRole("button", { name: "Add WEB-1 to cycle" }),
		);
		expect(within(pane("In this cycle")).getByText("WEB-1")).toBeTruthy();
		expect(totals()).toBe("3 points");
		expect(server.find((issue) => issue.id === "WEB-1")?.cycleId).toBeNull();
		await act(async () => resolve());
	});

	test("a move refetches the item's page, its activity and My work", async () => {
		const user = await renderPlanner();
		await Promise.all([
			queryClient.prefetchQuery(issueQueryOptions({ issueId: "WEB-1" })),
			queryClient.prefetchQuery(
				issueActivityQueryOptions({ issueId: "WEB-1" }),
			),
			queryClient.prefetchQuery(myIssuesQueryOptions({ workspaceId: "team" })),
		]);
		requested.length = 0;
		await user.click(
			screen.getByRole("button", { name: "Add WEB-1 to cycle" }),
		);
		await act(async () => {});
		expect(requested).toContain("/rpc/issue/find");
		expect(requested).toContain("/rpc/activity/findForIssue");
		expect(requested).toContain("/rpc/issues/findMine");
	});

	test("a failed move puts the item back", async () => {
		failUpdates = true;
		const user = await renderPlanner();
		await user.click(
			screen.getByRole("button", { name: "Add WEB-1 to cycle" }),
		);
		expect(await within(pane("Backlog")).findByText("WEB-1")).toBeTruthy();
		expect(totals()).toBe("0 points");
	});

	test("adds every selected backlog item to the cycle at once", async () => {
		server = [
			item("WEB-1", 3, null),
			item("WEB-2", null, null),
			item("WEB-3", 2, null),
			item("WEB-4", 1, null),
		];
		const user = await renderPlanner();
		for (const id of ["WEB-1", "WEB-2", "WEB-3"]) {
			await user.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
		}

		await user.click(screen.getByRole("button", { name: "Add 3 to cycle" }));
		const planned = pane("In this cycle");
		for (const id of ["WEB-1", "WEB-2", "WEB-3"]) {
			expect(within(planned).getByText(id)).toBeTruthy();
		}
		expect(within(pane("Backlog")).getByText("WEB-4")).toBeTruthy();
		expect(totals()).toBe("5 points · 1 unestimated");
		expect(
			screen.queryByRole("button", { name: /^Add \d+ to cycle$/ }),
		).toBeNull();
		expect(document.activeElement).toBe(
			screen.getByRole("button", { name: "Add WEB-4 to cycle" }),
		);
		expect(updates).toEqual([
			{ id: "WEB-1", cycleId: "c1" },
			{ id: "WEB-2", cycleId: "c1" },
			{ id: "WEB-3", cycleId: "c1" },
		]);
	});

	test("adding twenty items refetches the list and the totals once", async () => {
		const ids = Array.from({ length: 20 }, (_, n) => `WEB-${n + 1}`);
		server = ids.map((id) => item(id, 1, null));
		const user = await renderPlanner();
		await queryClient.prefetchQuery(
			myIssuesQueryOptions({ workspaceId: "team" }),
		);
		for (const id of ids) {
			await user.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
		}
		let resolve = () => {};
		gate = new Promise((done) => {
			resolve = done;
		});
		requested.length = 0;

		await user.click(screen.getByRole("button", { name: "Add 20 to cycle" }));
		await act(async () => resolve());
		await waitFor(() =>
			expect(queryClient.isMutating() + queryClient.isFetching()).toBe(0),
		);

		const count = (path: string) =>
			requested.filter((pathname) => pathname === path).length;
		expect(count("/rpc/issue/update")).toBe(20);
		expect(count("/rpc/issues/find")).toBe(1);
		expect(count("/rpc/cycles/find")).toBe(1);
		expect(count("/rpc/issues/findMine")).toBe(1);
	});

	test("a selected item that leaves the backlog comes back unselected", async () => {
		const user = await renderPlanner();
		await user.click(screen.getByRole("checkbox", { name: "Select WEB-1" }));
		await user.click(
			screen.getByRole("button", { name: "Add WEB-1 to cycle" }),
		);
		await user.click(
			screen.getByRole("button", { name: "Remove WEB-1 from cycle" }),
		);
		expect(
			screen.getByRole("checkbox", { name: "Select WEB-1", checked: false }),
		).toBeTruthy();
		expect(
			screen.queryByRole("button", { name: /^Add \d+ to cycle$/ }),
		).toBeNull();
	});

	test("a selected item that leaves the backlog stops counting", async () => {
		const user = await renderPlanner();
		await user.click(screen.getByRole("checkbox", { name: "Select WEB-1" }));
		await user.click(screen.getByRole("checkbox", { name: "Select WEB-2" }));
		expect(screen.getByRole("button", { name: "Add 2 to cycle" })).toBeTruthy();

		await user.click(
			screen.getByRole("button", { name: "Add WEB-1 to cycle" }),
		);
		await user.click(screen.getByRole("button", { name: "Add 1 to cycle" }));
		expect(updates).toEqual([
			{ id: "WEB-1", cycleId: "c1" },
			{ id: "WEB-2", cycleId: "c1" },
		]);
	});

	test("only backlog items can be selected", async () => {
		server = [item("WEB-1", 3, null), item("WEB-2", 1, "c1")];
		await renderPlanner();
		expect(screen.getByRole("checkbox", { name: "Select WEB-1" })).toBeTruthy();
		expect(screen.queryByRole("checkbox", { name: "Select WEB-2" })).toBeNull();
	});

	test("shows the recent velocity next to the total", async () => {
		cycles = [
			completedCycle("Cycle 1", 5, 2),
			completedCycle("Cycle 2", 4, 3),
			completedCycle("Cycle 3", 3, 2),
		];
		server = [item("WEB-1", 2, "c1"), item("WEB-2", null, "c1")];
		await renderPlanner();
		expect(totals()).toBe("2 points · 1 unestimated · velocity 2.3 points");
	});

	test("says the cycle is over velocity once the plan passes it", async () => {
		cycles = [completedCycle("Cycle 1", 4, 2)];
		server = [item("WEB-1", 2, "c1"), item("WEB-2", 1, null)];
		const user = await renderPlanner();
		expect(totals()).toBe("2 points · velocity 2 points");

		await user.click(
			screen.getByRole("button", { name: "Add WEB-2 to cycle" }),
		);
		expect(totals()).toBe("3 points · velocity 2 points · over velocity");
		expect(await screen.findByText(/over velocity$/)).toBeTruthy();
	});

	test("shows no velocity without a completed cycle to measure", async () => {
		cycles = [completedCycle("Cycle 1", 0, 0)];
		server = [item("WEB-1", 3, "c1")];
		await renderPlanner();
		expect(totals()).toBe("3 points");
		expect(screen.queryByText(/velocity/)).toBeNull();
	});
});
