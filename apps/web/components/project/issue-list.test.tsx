import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
// ui-sdk's shared shortcuts stay inert when they load before the DOM exists.
import type { tables } from "@smelp/db";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import {
	type GroupBy,
	type IssueGroup,
	issueGroups,
} from "#/lib/board-grouping";
import { formatShortDay } from "#/lib/day";
import type { ListSort } from "#/lib/issue-list-sort";
import type { Placement } from "#/lib/rank";
import {
	act,
	cleanup,
	render,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/dom";
import { IssueList } from "./issue-list";

afterEach(cleanup);

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
	{ id: "done", name: "Done", color: "#22c55e", group: "completed" },
] as tables["state"][];

const issues = [
	{
		id: "WEB-1",
		title: "Ship the list",
		type: "task",
		state: "todo",
		assignee: null,
		priority: "none",
		dueDate: "2026-12-01",
		rank: "a1",
		updatedAt: 0,
	},
	{
		id: "WEB-2",
		title: "Polish the list",
		type: "task",
		state: "todo",
		assignee: null,
		priority: "none",
		dueDate: null,
		rank: "a2",
		updatedAt: 0,
	},
] as tables["issue"][];

async function renderList(
	sort: ListSort | undefined,
	onStateChange?: (issueId: string, stateId: string) => void,
	items: tables["issue"][] = issues,
	grouping?: { by: GroupBy; groups: IssueGroup[] },
) {
	const onChange = mock((_: ListSort | undefined) => {});
	const onMove = mock((_id: string, _placement: Placement) => {});
	const root = createRootRoute({
		component: () => (
			<IssueList
				issues={items}
				states={states}
				members={[]}
				workspaceId="team"
				sorting={{ sort, onChange }}
				reorder={{ firstId: "WEB-0", lastId: "WEB-9", onMove }}
				onStateChange={onStateChange}
				grouping={grouping}
			/>
		),
	});
	const router = createRouter({
		routeTree: root,
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(<RouterProvider router={router} />);
	await screen.findByText(items[0].title);
	return { onChange, onMove, router, user: userEvent.setup() };
}

describe("IssueList compact sort bar", () => {
	test("choosing Due sorts by due date, earliest first", async () => {
		const { onChange, user } = await renderList(undefined);
		expect(
			screen.queryByRole("button", { name: /Sort (a|de)scending/ }),
		).toBeNull();
		await user.click(screen.getByRole("button", { name: "Sort: Rank" }));
		await user.click(screen.getByRole("menuitemradio", { name: "Due" }));
		expect(onChange).toHaveBeenLastCalledWith("due");
		expect(screen.queryByRole("menuitemradio", { name: "Due" })).toBeNull();
	});

	test("the direction toggle reverses the sort", async () => {
		const { onChange, user } = await renderList("due");
		await user.click(screen.getByRole("button", { name: "Sort descending" }));
		expect(onChange).toHaveBeenLastCalledWith("-due");
	});

	test("Rank clears the sort", async () => {
		const { onChange, user } = await renderList("-due");
		await user.click(screen.getByRole("button", { name: "Sort: Due" }));
		await user.click(screen.getByRole("menuitemradio", { name: "Rank" }));
		expect(onChange).toHaveBeenLastCalledWith(undefined);
	});

	test("shows the due date in the title cell for the compact row", async () => {
		await renderList(undefined);
		const titleCell = screen
			.getByRole("link", { name: "Ship the list" })
			.closest("td") as HTMLElement;
		expect(
			within(titleCell).getByText(formatShortDay("2026-12-01")),
		).toBeDefined();
	});
});

describe("IssueList move menu", () => {
	test("moves an item to the top of the whole backlog", async () => {
		const { onMove, user } = await renderList(undefined);
		await user.click(
			screen.getByRole("button", { name: "Move WEB-2 in the backlog" }),
		);
		await user.click(screen.getByRole("menuitem", { name: "Move to top" }));
		expect(onMove).toHaveBeenLastCalledWith("WEB-2", { before: "WEB-0" });
	});

	test("moves an item below the next row, and not past the last row", async () => {
		const { onMove, user } = await renderList(undefined);
		await user.click(
			screen.getByRole("button", { name: "Move WEB-1 in the backlog" }),
		);
		await user.click(screen.getByRole("menuitem", { name: "Move down" }));
		expect(onMove).toHaveBeenLastCalledWith("WEB-1", { after: "WEB-2" });

		await user.click(
			screen.getByRole("button", { name: "Move WEB-2 in the backlog" }),
		);
		expect(
			screen
				.getByRole("menuitem", { name: "Move down" })
				.getAttribute("aria-disabled"),
		).toBe("true");
	});

	test("is only there in backlog order", async () => {
		await renderList("due");
		expect(
			screen.queryByRole("button", { name: /in the backlog$/ }),
		).toBeNull();
	});
});

describe("IssueList state select", () => {
	test("choosing another state in a row changes that item's state, and stays on the list", async () => {
		const onStateChange = mock((_issueId: string, _stateId: string) => {});
		const { router, user } = await renderList(undefined, onStateChange);
		await user.click(screen.getByRole("combobox", { name: "State of WEB-2" }));
		await user.click(screen.getByRole("option", { name: "Done" }));
		expect(onStateChange).toHaveBeenCalledTimes(1);
		expect(onStateChange).toHaveBeenLastCalledWith("WEB-2", "done");
		expect(router.state.location.pathname).toBe("/");
	});

	test("is read-only without onStateChange", async () => {
		await renderList(undefined);
		expect(screen.queryByRole("combobox", { name: /^State of/ })).toBeNull();
	});
});

describe("IssueList keyboard", () => {
	const three = [
		...issues,
		{ ...issues[1], id: "WEB-3", title: "Test the list", rank: "a3" },
	] as tables["issue"][];
	const focusedRow = () =>
		document.activeElement
			?.closest("[data-row-id]")
			?.getAttribute("data-row-id");

	test("J and K move focus between rows and stop at the ends", async () => {
		const { user } = await renderList(undefined, undefined, three);
		await user.keyboard("j");
		expect(focusedRow()).toBe("WEB-1");
		await user.keyboard("jjj");
		expect(focusedRow()).toBe("WEB-3");
		await user.keyboard("k");
		expect(focusedRow()).toBe("WEB-2");
		await user.keyboard("kk");
		expect(focusedRow()).toBe("WEB-1");
	});

	test("Enter opens the focused item", async () => {
		const { router, user } = await renderList(undefined, undefined, three);
		await user.keyboard("jj{Enter}");
		expect(router.state.location.pathname).toBe("/team/browse/WEB-2");
	});

	test("S changes the focused row's state without the mouse, then J goes on", async () => {
		const onStateChange = mock((_issueId: string, _stateId: string) => {});
		const { router, user } = await renderList(undefined, onStateChange, three);
		await user.keyboard("jjj");
		await user.keyboard("s");
		await screen.findByRole("option", { name: "Done" });
		await user.keyboard("{ArrowDown}{Enter}");
		expect(onStateChange).toHaveBeenCalledTimes(1);
		expect(onStateChange).toHaveBeenLastCalledWith("WEB-3", "done");
		expect(router.state.location.pathname).toBe("/");
		await waitFor(() => expect(focusedRow()).toBe("WEB-3"));
		expect(document.activeElement?.tagName).toBe("A");
		await user.keyboard("k");
		expect(focusedRow()).toBe("WEB-2");
	});

	test("S does nothing without a focused row, or while typing", async () => {
		const onStateChange = mock((_issueId: string, _stateId: string) => {});
		const { user } = await renderList(undefined, onStateChange, three);
		await user.keyboard("s");
		expect(screen.queryByRole("listbox")).toBeNull();
		const input = document.createElement("input");
		document.body.append(input);
		input.focus();
		await user.keyboard("js");
		expect(input.value).toBe("js");
		expect(focusedRow()).toBeUndefined();
		expect(screen.queryByRole("listbox")).toBeNull();
		input.remove();
	});
});

describe("IssueList with many items", () => {
	const many = Array.from({ length: 500 }, (_, n) => ({
		...issues[1],
		id: `WEB-${n + 1}`,
		title: `Item ${n + 1}`,
		rank: `a${String(n).padStart(4, "0")}`,
	})) as tables["issue"][];

	// Happy DOM lays nothing out, so the list's viewport is given a height.
	const offsetHeight = Object.getOwnPropertyDescriptor(
		HTMLElement.prototype,
		"offsetHeight",
	);
	beforeEach(() => {
		Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
			configurable: true,
			get: () => 600,
		});
	});
	afterEach(() => {
		if (offsetHeight) {
			Object.defineProperty(
				HTMLElement.prototype,
				"offsetHeight",
				offsetHeight,
			);
		}
	});

	test("renders the rows near the top, not all of them", async () => {
		await renderList(undefined, undefined, many);
		const rows = within(screen.getByRole("table")).getAllByRole("row");
		expect(rows.length).toBeGreaterThan(1);
		expect(rows.length).toBeLessThan(50);
		expect(screen.queryByText("Item 500")).toBeNull();
	});
});

describe("IssueList sections", () => {
	const grouped = [
		{ ...issues[0], priority: "high" },
		issues[1],
		{
			...issues[1],
			id: "WEB-3",
			title: "Test the list",
			rank: "a3",
			priority: "high",
		},
	] as tables["issue"][];
	const grouping = {
		by: "priority" as const,
		groups: issueGroups(grouped, "priority", {
			members: [],
			modules: [],
			issues: [],
		}),
	};

	test("puts a header with its count above each group's rows", async () => {
		await renderList(undefined, undefined, grouped, grouping);
		const rows = screen
			.getAllByRole("row")
			.slice(1)
			.map((row) => row.textContent?.replace(/\s+/g, " ").trim());
		expect(rows[0]).toBe("High2");
		expect(rows[1]).toContain("WEB-1");
		expect(rows[2]).toContain("WEB-3");
		expect(rows[3]).toBe("None1");
		expect(rows[4]).toContain("WEB-2");
	});

	test("moves an item only within its section", async () => {
		const { onMove, user } = await renderList(
			undefined,
			undefined,
			grouped,
			grouping,
		);
		await user.click(
			screen.getByRole("button", { name: "Move WEB-3 in the backlog" }),
		);
		await user.click(screen.getByRole("menuitem", { name: "Move up" }));
		expect(onMove).toHaveBeenLastCalledWith("WEB-3", { before: "WEB-1" });
	});
});
