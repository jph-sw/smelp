import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { IssueCard, ProjectMember, tables } from "@smelp/db";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { createMenuController } from "@ui-sdk/react/menu";
import { type ReactNode, useState } from "react";
import { IssueItem } from "#/components/kanban/issue-item";
import {
	type IssueFieldChanges,
	IssueList,
} from "#/components/project/issue-list";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	userEvent,
	waitFor,
} from "#/test/dom";
import { ItemContextMenu } from "./item-context-menu";

afterEach(cleanup);

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
	{ id: "done", name: "Done", color: "#22c55e", group: "completed" },
] as tables["state"][];

const members = [
	{ userId: "ada", displayName: "Ada", fullName: "Ada Lovelace" },
	{ userId: "grace", displayName: "Grace", fullName: "Grace Hopper" },
] as ProjectMember[];

const issues = [
	{
		id: "WEB-1",
		projectId: "web",
		title: "Ship the board",
		type: "task",
		state: "todo",
		assignee: null,
		priority: "none",
		dueDate: null,
		estimate: null,
		rank: "a1",
		updatedAt: 0,
	},
	{
		id: "WEB-2",
		projectId: "web",
		title: "Polish the board",
		type: "task",
		state: "todo",
		assignee: "ada",
		priority: "high",
		dueDate: null,
		estimate: null,
		rank: "a2",
		updatedAt: 0,
	},
] as IssueCard[];

type Changes = { assignee?: string | null; priority?: string };

// The board's cards and its one context menu, wired the way the project page
// wires them.
function Board({
	onMove,
	onFieldChange,
}: {
	onMove?: (id: string, state: string) => void;
	onFieldChange?: (id: string, changes: Changes) => void;
}) {
	const [menu] = useState(() => createMenuController<string>());
	return (
		<>
			<ItemContextMenu
				controller={menu}
				issue={(id) => issues.find((issue) => issue.id === id)}
				workspaceId="team"
				states={states}
				members={members}
				labels={[]}
				onMove={onMove}
				onFieldChange={onFieldChange}
			/>
			{issues.map((issue, index) => (
				<IssueItem
					key={issue.id}
					issue={issue}
					column={issue.state}
					index={index}
					workspaceId="team"
					contextMenu={menu}
				/>
			))}
		</>
	);
}

async function renderInRouter(ui: () => ReactNode) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { enabled: false, staleTime: Infinity } },
	});
	queryClient.setQueryData(["auth", "me"], { id: "ada" });
	const router = createRouter({
		routeTree: createRootRoute({ component: ui }),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	await screen.findByText(issues[0].title);
	return { router, user: userEvent.setup() };
}

// The browser turns Shift+F10 and the context-menu key into a contextmenu event
// on the focused element, which Happy DOM doesn't.
const pressShiftF10 = () => {
	const focused = document.activeElement;
	if (focused) fireEvent.contextMenu(focused);
};

const cardLink = (id: string) =>
	document.querySelector(`[data-card-id="${id}"] a`) as HTMLElement;

describe("item context menu on the board", () => {
	test("right-clicking a card opens its menu, and a state moves that card", async () => {
		const onMove = mock((_id: string, _state: string) => {});
		const { router, user } = await renderInRouter(() => (
			<Board onMove={onMove} onFieldChange={() => {}} />
		));
		fireEvent.contextMenu(cardLink("WEB-2"), { clientX: 40, clientY: 40 });
		await user.click(await screen.findByRole("menuitem", { name: "State" }));
		await user.click(
			await screen.findByRole("menuitemradio", { name: "Done" }),
		);
		expect(onMove.mock.calls).toEqual([["WEB-2", "done"]]);
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(router.state.location.pathname).toBe("/");
	});

	test("Shift+F10 on a focused card opens its menu, and a priority changes it", async () => {
		const onFieldChange = mock((_id: string, _changes: Changes) => {});
		const { user } = await renderInRouter(() => (
			<Board onMove={() => {}} onFieldChange={onFieldChange} />
		));
		cardLink("WEB-1").focus();
		pressShiftF10();
		await user.click(await screen.findByRole("menuitem", { name: "Priority" }));
		await user.click(
			await screen.findByRole("menuitemradio", { name: /Urgent/ }),
		);
		expect(onFieldChange.mock.calls).toEqual([
			["WEB-1", { priority: "urgent" }],
		]);
		await waitFor(() => expect(document.activeElement).toBe(cardLink("WEB-1")));
	});

	test("Copy key copies that card's key", async () => {
		const writeText = spyOn(navigator.clipboard, "writeText").mockResolvedValue(
			undefined,
		);
		const { user } = await renderInRouter(() => <Board />);
		fireEvent.contextMenu(cardLink("WEB-2"));
		await user.click(await screen.findByRole("menuitem", { name: "Copy key" }));
		expect(writeText.mock.calls).toEqual([["WEB-2"]]);
		writeText.mockRestore();
	});

	test("without edit callbacks, the menu only copies", async () => {
		await renderInRouter(() => <Board />);
		fireEvent.contextMenu(cardLink("WEB-1"));
		await screen.findByRole("menuitem", { name: "Copy link" });
		expect(screen.queryByRole("menuitem", { name: "State" })).toBeNull();
		expect(screen.queryByRole("menuitem", { name: "Assignee" })).toBeNull();
	});
});

function List({
	onStateChange,
	onFieldChange,
}: {
	onStateChange?: (id: string, state: string) => void;
	onFieldChange?: (id: string, changes: IssueFieldChanges) => void;
}) {
	return (
		<IssueList
			issues={issues}
			states={states}
			members={members}
			workspaceId="team"
			onStateChange={onStateChange}
			onFieldChange={onFieldChange}
		/>
	);
}

const row = (id: string) =>
	document.querySelector(`[data-row-id="${id}"]`) as HTMLElement;

describe("item context menu in the list", () => {
	test("right-clicking a row opens its menu, and an assignee changes that row", async () => {
		const onFieldChange = mock(
			(_id: string, _changes: IssueFieldChanges) => {},
		);
		const { router, user } = await renderInRouter(() => (
			<List onFieldChange={onFieldChange} />
		));
		fireEvent.contextMenu(row("WEB-1").querySelector("td") as HTMLElement);
		await user.click(await screen.findByRole("menuitem", { name: "Assignee" }));
		await user.click(
			await screen.findByRole("menuitemradio", { name: /Grace/ }),
		);
		expect(onFieldChange.mock.calls).toEqual([
			["WEB-1", { assignee: "grace" }],
		]);
		expect(router.state.location.pathname).toBe("/");
	});

	test("Shift+F10 on a focused row opens its menu, and a state moves it", async () => {
		const onStateChange = mock((_id: string, _state: string) => {});
		const { user } = await renderInRouter(() => (
			<List onStateChange={onStateChange} />
		));
		(row("WEB-2").querySelector("a") as HTMLElement).focus();
		pressShiftF10();
		await user.click(await screen.findByRole("menuitem", { name: "State" }));
		await user.click(
			await screen.findByRole("menuitemradio", { name: "Done" }),
		);
		expect(onStateChange.mock.calls).toEqual([["WEB-2", "done"]]);
	});

	test("a read-only list's menu only copies", async () => {
		await renderInRouter(() => <List />);
		fireEvent.contextMenu(row("WEB-1"));
		await screen.findByRole("menuitem", { name: "Copy branch name" });
		expect(screen.queryByRole("menuitem", { name: "Priority" })).toBeNull();
	});
});
