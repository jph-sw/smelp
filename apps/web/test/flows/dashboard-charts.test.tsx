import { afterEach, describe, expect, test } from "bun:test";
import { renderApp } from "#/test/app";
import { cleanup, screen, waitFor, within } from "#/test/dom";
import { workspaceApi } from "./workspace-api";

let api: ReturnType<typeof workspaceApi>;

afterEach(() => {
	cleanup();
	api.restore();
});

const gadget = (
	id: string,
	type: string,
	title: string,
	config: Record<string, unknown>,
	position: number,
) => ({
	id,
	dashboardId: "d-1",
	type,
	title,
	config: { query: "is:open", savedSearchId: null, ...config },
	position,
	width: 2,
	height: 2,
	createdAt: 0,
	updatedAt: 0,
});

const value = (key: string | null, label: string, filter: string | null) => ({
	key,
	label,
	color: null,
	filter,
});

const RESULTS: Record<string, unknown> = {
	"g-4": {
		type: "breakdown",
		data: {
			query: "is:open",
			savedSearchName: null,
			total: 4,
			segments: [
				{ ...value("bug", "bug", "type:bug"), count: 3 },
				{ ...value(null, "No label", null), count: 1 },
			],
		},
	},
	"g-1": {
		type: "count",
		data: {
			query: "type:bug is:open",
			savedSearchName: null,
			total: 73,
			createdThisWeek: 4,
			weekStart: "2026-11-30",
		},
	},
	"g-2": {
		type: "breakdown",
		data: {
			query: "is:open",
			savedSearchName: null,
			total: 9,
			segments: [
				{
					...value("u-1", "Ada Lovelace", 'assignee:"Ada Lovelace"'),
					count: 6,
				},
				{ ...value(null, "Unassigned", "assignee:none"), count: 3 },
			],
		},
	},
	"g-3": {
		type: "twoWayTable",
		data: {
			query: "type:bug OR type:story",
			savedSearchName: null,
			total: 5,
			cells: [
				{
					row: value("high", "high", "priority:high"),
					column: value("todo", "Todo", 'state:"Todo"'),
					count: 2,
				},
				{
					row: value("none", "none", "priority:none"),
					column: value("done", "Done", 'state:"Done"'),
					count: 3,
				},
			],
		},
	},
};

function serve() {
	api = workspaceApi(
		{ items: [] },
		{
			"dashboards/get": () => ({
				id: "d-1",
				workspaceId: "team",
				userId: "someone-else",
				name: "Charts",
				shared: 1,
				createdAt: 0,
				updatedAt: 0,
				canEdit: false,
				gadgets: [
					gadget("g-1", "count", "Open bugs", { compare: true }, 0),
					gadget(
						"g-2",
						"breakdown",
						"By assignee",
						{ groupBy: "assignee", chart: "donut" },
						1,
					),
					gadget(
						"g-3",
						"twoWayTable",
						"Priority by state",
						{ rows: "priority", columns: "state" },
						2,
					),
					gadget(
						"g-4",
						"breakdown",
						"By type",
						{ groupBy: "type", chart: "bar" },
						3,
					),
				],
			}),
			"dashboards/gadgets/run": (input) =>
				RESULTS[(input as { id: string }).id],
			"issues/search": () => [],
		},
	);
}

describe("chart gadgets", () => {
	test("a count shows its number and the items created this week", async () => {
		serve();
		await renderApp("/team/dashboards/d-1");
		const count = await screen.findByRole("listitem", { name: "Open bugs" });
		await within(count).findByText("73");
		expect(count.textContent).toContain("4 created since");
	});

	test("clicking a breakdown's legend entry opens the search narrowed to it", async () => {
		serve();
		const { user, router } = await renderApp("/team/dashboards/d-1");
		const donut = await screen.findByRole("listitem", { name: "By assignee" });
		const legend = await within(donut).findByRole("list", {
			name: "Work items by assignee",
		});
		expect(
			within(legend)
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual(["Ada Lovelace6 · 67%", "Unassigned3 · 33%"]);
		await user.click(
			within(legend).getByRole("link", {
				name: "Ada Lovelace: 6 work items, open in search",
			}),
		);
		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/team/search"),
		);
		expect(router.state.location.search).toEqual({
			q: 'is:open assignee:"Ada Lovelace"',
		});
	});

	test("a two-way table links each count to both values, keeping an OR query whole", async () => {
		serve();
		const { user, router } = await renderApp("/team/dashboards/d-1");
		const table = await screen.findByRole("listitem", {
			name: "Priority by state",
		});
		await within(table).findByRole("table");
		expect(
			within(table)
				.getAllByRole("rowheader")
				.map((head) => head.textContent),
		).toEqual(["High", "No priority"]);
		await user.click(
			within(table).getByRole("link", {
				name: "High, Todo: 2 work items, open in search",
			}),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({
				q: '(type:bug OR type:story) priority:high state:"Todo"',
			}),
		);
	});

	test("a bar breakdown links each bar, and leaves a value search can't name as text", async () => {
		serve();
		const { user, router } = await renderApp("/team/dashboards/d-1");
		const bars = await screen.findByRole("listitem", { name: "By type" });
		await within(bars).findByText("No label");
		expect(within(bars).queryByRole("link", { name: /No label/ })).toBeNull();
		await user.click(
			within(bars).getByRole("link", {
				name: "Bug: 3 work items, open in search",
			}),
		);
		await waitFor(() =>
			expect(router.state.location.search).toEqual({ q: "is:open type:bug" }),
		);
	});
});
