import { afterEach, describe, expect, test } from "bun:test";
// ui-sdk's shared shortcuts stay inert when they load before the DOM exists.
import type { tables } from "@smelp/db";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { act, cleanup, render, screen, userEvent } from "#/test/dom";
import { IssueList } from "./issue-list";

afterEach(cleanup);

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
] as tables["state"][];

const issues = [1, 2, 3, 4].map((n) => ({
	id: `WEB-${n}`,
	title: `Item ${n}`,
	type: "task",
	state: "todo",
	assignee: null,
	priority: "none",
	dueDate: null,
	rank: `a${n}`,
	updatedAt: 0,
})) as tables["issue"][];

async function renderList() {
	let picked: ReadonlySet<string> = new Set();
	function List() {
		const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
		picked = selected;
		return (
			<IssueList
				issues={issues}
				states={states}
				members={[]}
				workspaceId="team"
				selection={{ selected, onChange: setSelected }}
			/>
		);
	}
	const router = createRouter({
		routeTree: createRootRoute({ component: List }),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(<RouterProvider router={router} />);
	await screen.findByText("Item 1");
	return { picked: () => [...picked].sort(), user: userEvent.setup() };
}

const box = (name: string) => screen.getByRole("checkbox", { name });

describe("IssueList selection", () => {
	test("each row's checkbox picks and unpicks it", async () => {
		const { picked, user } = await renderList();
		await user.click(box("Select WEB-2"));
		expect(picked()).toEqual(["WEB-2"]);
		expect(box("Select WEB-2").getAttribute("aria-checked")).toBe("true");
		await user.click(box("Select WEB-2"));
		expect(picked()).toEqual([]);
	});

	test("shift-click picks the range from the last row clicked", async () => {
		const { picked, user } = await renderList();
		await user.click(box("Select WEB-1"));
		await user.keyboard("{Shift>}");
		await user.click(box("Select WEB-3"));
		await user.keyboard("{/Shift}");
		expect(picked()).toEqual(["WEB-1", "WEB-2", "WEB-3"]);
	});

	test("the header checkbox picks every row shown, and is mixed in between", async () => {
		const { picked, user } = await renderList();
		const all = box("Select all shown items");
		expect(all.getAttribute("aria-checked")).toBe("false");
		await user.click(box("Select WEB-4"));
		expect(all.getAttribute("aria-checked")).toBe("mixed");
		await user.click(all);
		expect(picked()).toEqual(["WEB-1", "WEB-2", "WEB-3", "WEB-4"]);
		await user.click(all);
		expect(picked()).toEqual([]);
	});

	test("X picks the focused row", async () => {
		const { picked, user } = await renderList();
		screen.getByRole("link", { name: "Item 3" }).focus();
		await user.keyboard("x");
		expect(picked()).toEqual(["WEB-3"]);
	});
});
