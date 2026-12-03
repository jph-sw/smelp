import { afterEach, expect, test } from "bun:test";
import type { IssueCard, tables } from "@smelp/db";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { formatDay } from "#/lib/day";
import { act, cleanup, render, screen, userEvent, within } from "#/test/dom";
import { IssueCalendar } from "./issue-calendar";

afterEach(cleanup);

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
	{ id: "done", name: "Done", color: "#22c55e", group: "completed" },
] as tables["state"][];

const item = (id: string, dueDate: string | null, state = "todo") =>
	({
		id,
		title: `Item ${id}`,
		type: "task",
		state,
		assignee: null,
		priority: "none",
		dueDate,
		rank: id,
		updatedAt: 0,
	}) as IssueCard;

async function renderCalendar(issues: IssueCard[]) {
	const root = createRootRoute({
		component: () => (
			<IssueCalendar
				issues={issues}
				states={states}
				workspaceId="team"
				today="2026-12-10"
				onDueDateChange={() => {}}
			/>
		),
	});
	const router = createRouter({
		routeTree: root,
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(<RouterProvider router={router} />);
	await screen.findByRole("heading", { level: 2 });
	return userEvent.setup();
}

const dayCell = (day: string) =>
	screen.getByRole("listitem", { name: new RegExp(`^${formatDay(day)},`) });

test("an item shows on its due date, and overdue open items are marked", async () => {
	await renderCalendar([
		item("WEB-1", "2026-12-15"),
		item("WEB-2", "2026-12-01"),
		item("WEB-3", "2026-12-01", "done"),
		item("WEB-4", null),
	]);
	expect(
		within(dayCell("2026-12-15")).getByRole("link", { name: /Item WEB-1/ }),
	).toBeTruthy();
	const first = dayCell("2026-12-01");
	expect(
		within(first)
			.getByRole("link", { name: /Item WEB-2/ })
			.getAttribute("data-overdue"),
	).toBe("true");
	expect(
		within(first)
			.getByRole("link", { name: /Item WEB-3/ })
			.getAttribute("data-overdue"),
	).toBeNull();
	expect(
		screen.getByText("1 work item has no due date and isn't shown."),
	).toBeTruthy();
});

test("a crowded day collapses to +N more, which lists them all", async () => {
	const user = await renderCalendar(
		["A", "B", "C", "D", "E"].map((id) => item(id, "2026-12-15")),
	);
	const cell = dayCell("2026-12-15");
	expect(within(cell).getAllByRole("link")).toHaveLength(2);
	await user.click(within(cell).getByRole("button", { name: "+3 more" }));
	expect(within(cell).getAllByRole("link")).toHaveLength(7);
});

test("week view and paging move the range", async () => {
	const user = await renderCalendar([item("WEB-1", "2026-12-15")]);
	await user.click(screen.getByRole("button", { name: "Week" }));
	expect(screen.getAllByRole("listitem", { name: /work item/ })).toHaveLength(
		7,
	);
	expect(screen.queryByRole("link", { name: /Item WEB-1/ })).toBeNull();
	await user.click(screen.getByRole("button", { name: "Next week" }));
	expect(dayCell("2026-12-15")).toBeTruthy();
	expect(screen.getByRole("link", { name: /Item WEB-1/ })).toBeTruthy();
});
