import { afterEach, describe, expect, mock, test } from "bun:test";
import type { tables } from "@smelp/db";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import type { CustomField } from "#/lib/data/custom-field";
import type { ListSort } from "#/lib/issue-list-sort";
import { act, cleanup, render, screen, userEvent } from "#/test/dom";
import { IssueList } from "./issue-list";

afterEach(cleanup);

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
] as tables["state"][];

const field = (
	id: string,
	name: string,
	type: CustomField["type"],
	options: { id: string; name: string }[] = [],
) => ({ id, name, type, options }) as CustomField;

const fields = [
	field("tier", "Tier", "select", [
		{ id: "o-gold", name: "Gold" },
		{ id: "o-silver", name: "Silver" },
	]),
	field("signed", "Signed off", "checkbox"),
];

const item = (
	id: string,
	rank: string,
	customFields: Record<string, string | boolean>,
) => ({
	...({
		id,
		title: `Item ${id}`,
		type: "task",
		state: "todo",
		assignee: null,
		priority: "none",
		dueDate: null,
		rank,
		updatedAt: 0,
	} as tables["issue"]),
	customFields,
});

async function renderList(shown: string[], sort?: ListSort) {
	const onSort = mock((_: ListSort | undefined) => {});
	const onShownChange = mock((_: string[]) => {});
	const root = createRootRoute({
		component: () => (
			<IssueList
				issues={[
					item("WEB-1", "a1", { tier: "o-silver", signed: true }),
					item("WEB-2", "a2", { tier: "o-gold" }),
				]}
				states={states}
				members={[]}
				workspaceId="team"
				sorting={{ sort, onChange: onSort }}
				customFields={{ fields, shown, onShownChange }}
			/>
		),
	});
	const router = createRouter({
		routeTree: root,
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(<RouterProvider router={router} />);
	await screen.findByText("Item WEB-1");
	return { onSort, onShownChange, user: userEvent.setup() };
}

const rowTitles = () =>
	screen
		.getAllByRole("link")
		.map((link) => link.textContent)
		.filter((text) => text?.startsWith("Item"));

describe("IssueList custom field columns", () => {
	test("shows a column per picked field with each item's value", async () => {
		await renderList(["tier", "signed"]);
		expect(screen.getByRole("columnheader", { name: "Tier" })).toBeDefined();
		expect(
			screen.getByRole("columnheader", { name: "Signed off" }),
		).toBeDefined();
		expect(screen.getByText("Silver")).toBeDefined();
		expect(screen.getByText("Gold")).toBeDefined();
		expect(screen.getByText("Yes")).toBeDefined();
	});

	test("a field's header sorts by it, in the field's option order", async () => {
		const { onSort, user } = await renderList(["tier"], "field:tier");
		expect(rowTitles()).toEqual(["Item WEB-2", "Item WEB-1"]);
		await user.click(screen.getByRole("button", { name: /^Tier/ }));
		expect(onSort).toHaveBeenLastCalledWith("-field:tier");
	});

	test("the Columns menu adds a field, keeping the fields' order", async () => {
		const { onShownChange, user } = await renderList(["signed"]);
		await user.click(screen.getByRole("button", { name: "Columns" }));
		await user.click(screen.getByRole("menuitemcheckbox", { name: "Tier" }));
		expect(onShownChange).toHaveBeenLastCalledWith(["tier", "signed"]);
	});
});
