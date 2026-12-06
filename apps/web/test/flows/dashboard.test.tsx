import { afterEach, describe, expect, test } from "bun:test";
import { renderApp } from "#/test/app";
import { cleanup, screen, waitFor, within } from "#/test/dom";
import { workspaceApi } from "./workspace-api";

let api: ReturnType<typeof workspaceApi>;

afterEach(() => {
	cleanup();
	api.restore();
});

const row = (id: string, title: string) => ({
	id,
	title,
	projectId: "WEB",
	assignee: null,
	updatedAt: 1,
	rank: id,
	stateName: "Todo",
	stateColor: "#888888",
	stateGroup: "unstarted",
	projectName: "Web",
	projectArchived: false,
	assigneeName: null,
	assigneeImage: null,
	match: { field: "title" },
});

type Gadget = {
	id: string;
	dashboardId: string;
	type: string;
	title: string;
	config: { query: string; columns: string[]; limit: number };
	position: number;
	width: number;
	height: number;
	createdAt: number;
	updatedAt: number;
};

// A dashboard API that keeps what the page sends, so a reload reads it back.
function serve() {
	const dashboards: Record<string, unknown>[] = [];
	let gadgets: Gadget[] = [];
	const get = (id: string) => ({
		...dashboards.find((dashboard) => dashboard.id === id),
		gadgets: [...gadgets].sort((a, b) => a.position - b.position),
	});
	api = workspaceApi(
		{ items: [] },
		{
			"dashboards/find": () => dashboards,
			"dashboards/get": (input) => get((input as { id: string }).id),
			"dashboards/create": (input) => {
				const created = {
					id: "d-1",
					workspaceId: "team",
					userId: "me",
					name: (input as { name: string }).name,
					shared: 0,
					createdAt: 0,
					updatedAt: 0,
					canEdit: true,
				};
				dashboards.push(created);
				return created;
			},
			"dashboards/gadgets/add": (input) => {
				const { dashboardId, type, title, config } = input as Gadget;
				const gadget = {
					id: `g-${gadgets.length + 1}`,
					dashboardId,
					type,
					title,
					config,
					position: gadgets.length,
					width: 2,
					height: 2,
					createdAt: 0,
					updatedAt: 0,
				};
				gadgets.push(gadget);
				return gadget;
			},
			"dashboards/gadgets/arrange": (input) => {
				const sent = (input as { gadgets: Gadget[] }).gadgets;
				gadgets = sent.flatMap((layout, position) => {
					const gadget = gadgets.find((found) => found.id === layout.id);
					return gadget ? [{ ...gadget, ...layout, position }] : [];
				});
				return gadgets;
			},
			"dashboards/gadgets/run": (input) => {
				const gadget = gadgets.find(
					(found) => found.id === (input as { id: string }).id,
				);
				const query = gadget?.config.query ?? "";
				return {
					type: "workItems",
					data: {
						query,
						savedSearchName: null,
						items: query.includes("bug")
							? [row("WEB-1", "Crash on save")]
							: [row("WEB-2", "Write docs"), row("WEB-3", "Ship it")],
						total: query.includes("bug") ? 1 : 2,
					},
				};
			},
		},
	);
}

const gadgetTitles = () =>
	within(screen.getByRole("list", { name: "Gadgets" }))
		.getAllByRole("listitem")
		.map((item) => item.getAttribute("aria-label"));

async function addGadget(
	user: Awaited<ReturnType<typeof renderApp>>["user"],
	title: string,
	query: string,
) {
	await user.click(screen.getByRole("button", { name: "Add gadget" }));
	const dialog = await screen.findByRole("dialog");
	const titleInput = within(dialog).getByLabelText("Title");
	await user.clear(titleInput);
	await user.type(titleInput, title);
	await user.type(within(dialog).getByLabelText("Search query"), query);
	await user.click(within(dialog).getByRole("button", { name: "Add gadget" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

describe("dashboards", () => {
	test("creates a dashboard, adds two Work items gadgets, and rearranges them", async () => {
		serve();
		const { user, router } = await renderApp("/team/dashboards");
		expect(
			await screen.findByRole("link", { name: /Dashboards/ }),
		).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "New dashboard" }));
		await user.type(screen.getByLabelText("Name"), "My week");
		await user.click(screen.getByRole("button", { name: "Create dashboard" }));
		await screen.findByRole("heading", { name: "My week" });
		expect(router.state.location.pathname).toBe("/team/dashboards/d-1");
		expect(router.state.location.search).toEqual({ edit: true });

		await addGadget(user, "Bugs", "type:bug");
		await addGadget(user, "Everything", "is:open");
		await waitFor(() => expect(gadgetTitles()).toEqual(["Bugs", "Everything"]));
		expect(api.inputsTo("dashboards/gadgets/add")).toEqual([
			{
				dashboardId: "d-1",
				type: "workItems",
				title: "Bugs",
				config: {
					query: "type:bug",
					savedSearchId: null,
					limit: 10,
					columns: ["state", "assignee"],
				},
			},
			expect.objectContaining({ title: "Everything" }),
		]);
		await screen.findByRole("link", { name: "Crash on save" });
		await screen.findByRole("link", { name: "Ship it" });

		await user.click(
			screen.getByRole("button", { name: "Move Everything earlier" }),
		);
		await waitFor(() => expect(gadgetTitles()).toEqual(["Everything", "Bugs"]));
		expect(api.inputsTo("dashboards/gadgets/arrange")).toEqual([
			{
				dashboardId: "d-1",
				gadgets: [
					{ id: "g-2", width: 2, height: 2 },
					{ id: "g-1", width: 2, height: 2 },
				],
			},
		]);

		await user.click(screen.getByRole("button", { name: "Done" }));
		await waitFor(() => expect(router.state.location.search).toEqual({}));
		expect(
			screen.queryByRole("button", { name: "Move Bugs earlier" }),
		).toBeNull();
		const bugs = screen.getByRole("listitem", { name: "Bugs" });
		expect(
			within(bugs)
				.getAllByRole("columnheader")
				.map((head) => head.textContent),
		).toEqual(["Key", "Title", "State", "Assignee"]);
	});

	test("a shared dashboard someone else owns opens read-only", async () => {
		api = workspaceApi(
			{ items: [] },
			{
				"dashboards/get": () => ({
					id: "d-9",
					workspaceId: "team",
					userId: "someone-else",
					name: "Team board",
					shared: 1,
					createdAt: 0,
					updatedAt: 0,
					canEdit: false,
					gadgets: [],
				}),
			},
		);
		await renderApp("/team/dashboards/d-9?edit=true");
		await screen.findByRole("heading", { name: "Team board" });
		expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Add gadget" })).toBeNull();
		expect(screen.getByText(/Shared with the workspace/)).toBeTruthy();
	});

	test("a member duplicates a shared dashboard and opens the copy as home", async () => {
		const teamBoard = {
			id: "d-9",
			workspaceId: "team",
			userId: "someone-else",
			name: "Team board",
			shared: 1,
			createdAt: 0,
			updatedAt: 0,
			canEdit: false,
		};
		const copy = {
			...teamBoard,
			id: "d-10",
			userId: "user-1",
			name: "Team board (copy)",
			shared: 0,
			canEdit: true,
		};
		const noHome = {
			dashboard: null,
			source: null,
			overview: false,
			workspaceDefault: null,
		};
		let home: Record<string, unknown> = noHome;
		api = workspaceApi(
			{ items: [] },
			{
				"dashboards/find": () => [teamBoard, copy],
				"dashboards/get": (input) => ({
					...((input as { id: string }).id === copy.id ? copy : teamBoard),
					gadgets: [],
				}),
				"dashboards/duplicate": () => copy,
				"issues/findMine": () => ({ items: [], next: null }),
				"issues/findMyDue": () => ({ items: [], next: null }),
				"dashboards/home": () => home,
				"dashboards/setHome": (input) => {
					const choice = (input as { home: unknown }).home;
					home =
						choice === "overview"
							? { ...noHome, overview: true }
							: typeof choice === "object"
								? {
										...noHome,
										dashboard: { id: copy.id, name: copy.name },
										source: "personal",
									}
								: noHome;
					return home;
				},
			},
		);
		const { user, router } = await renderApp("/team/dashboards/d-9");
		await screen.findByRole("heading", { name: "Team board" });
		// The sidebar lists what's shared with the workspace.
		const sharedNav = screen.getByRole("list", { name: "Shared dashboards" });
		expect(
			within(sharedNav).getByRole("link", { name: "Team board" }),
		).toBeTruthy();

		await user.click(
			screen.getByRole("button", { name: "More for this dashboard" }),
		);
		expect(screen.queryByRole("menuitem", { name: /Rename/ })).toBeNull();
		await user.click(
			await screen.findByRole("menuitem", { name: /Duplicate/ }),
		);
		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/team/dashboards/d-10"),
		);
		expect(api.inputsTo("dashboards/duplicate")).toEqual([{ id: "d-9" }]);
		await screen.findByRole("heading", { name: "Team board (copy)" });
		expect(screen.getByText("Private")).toBeTruthy();

		await user.click(
			screen.getByRole("button", { name: "More for this dashboard" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: /Open as my home/ }),
		);
		await screen.findByText(/Your home page/);
		expect(api.inputsTo("dashboards/setHome")).toEqual([
			{ workspaceId: "team", home: { dashboardId: "d-10" } },
		]);

		// The workspace now opens on the copy, with a way back to the overview.
		await user.click(screen.getByRole("link", { name: "Home" }));
		await screen.findByRole("heading", { name: "Team board (copy)" });
		expect(router.state.location.pathname).toBe("/team");
		await user.click(
			screen.getByRole("link", { name: "Go to the workspace overview" }),
		);
		await screen.findByRole("heading", { name: "Team" });
		await user.click(
			screen.getByRole("button", { name: "Make this page my home" }),
		);
		await waitFor(() =>
			expect(api.inputsTo("dashboards/setHome")).toContainEqual({
				workspaceId: "team",
				home: "overview",
			}),
		);
	});

	test("the owner shares a private dashboard with the workspace", async () => {
		const board = {
			id: "d-3",
			workspaceId: "team",
			userId: "user-1",
			name: "Mine",
			shared: 0,
			createdAt: 0,
			updatedAt: 0,
			canEdit: true,
		};
		api = workspaceApi(
			{ items: [] },
			{
				"dashboards/get": () => ({ ...board, gadgets: [] }),
				"dashboards/update": (input) => {
					board.shared = (input as { shared: boolean }).shared ? 1 : 0;
					return board;
				},
			},
		);
		const { user } = await renderApp("/team/dashboards/d-3");
		await screen.findByText("Private");
		await user.click(
			screen.getByRole("button", { name: "More for this dashboard" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: /Share with workspace/ }),
		);
		await screen.findByText("Shared with the workspace");
		expect(api.inputsTo("dashboards/update")).toEqual([
			{ id: "d-3", shared: true },
		]);
	});
});
