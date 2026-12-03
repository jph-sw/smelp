import { afterEach, describe, expect, test } from "bun:test";
import type { IssueCard, tables } from "@smelp/db";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Link,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { IssueItem } from "#/components/kanban/issue-item";
import { IssueList } from "#/components/project/issue-list";
import { act, cleanup, render, screen, userEvent } from "#/test/dom";
import { useItemTrail } from "./use-item-trail";

afterEach(cleanup);

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
] as tables["state"][];

const issue = (n: number) =>
	({
		id: `WEB-${n}`,
		title: `Item ${n}`,
		type: "task",
		state: "todo",
		assignee: null,
		priority: "none",
		dueDate: null,
		estimate: null,
		rank: `a${n}`,
		updatedAt: 0,
	}) as unknown as tables["issue"] & IssueCard;

// The list as a filter leaves it: WEB-2 and WEB-4 are filtered out.
const shown = [issue(1), issue(3), issue(5)];

function ItemPage() {
	const { id, issueId } = itemRoute.useParams();
	useItemTrail(id, issueId);
	return <h1>Page {issueId}</h1>;
}

const rootRoute = createRootRoute({ component: Outlet });
const listRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	component: () => (
		<>
			<IssueList
				issues={shown}
				states={states}
				members={[]}
				workspaceId="team"
			/>
			<Link to="/$id/browse/$issueId" params={{ id: "team", issueId: "WEB-3" }}>
				Elsewhere
			</Link>
		</>
	),
});
const boardRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/board",
	component: () =>
		shown.map((card, index) => (
			<IssueItem
				key={card.id}
				issue={card}
				column="todo"
				index={index}
				workspaceId="team"
				draggable={false}
				trail={shown.map((each) => each.id)}
			/>
		)),
});
const itemRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/$id/browse/$issueId",
	component: ItemPage,
});

async function renderAt(path: string) {
	const router = createRouter({
		routeTree: rootRoute.addChildren([listRoute, boardRoute, itemRoute]),
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	await act(() => router.load());
	render(<RouterProvider router={router} />);
	return { router, user: userEvent.setup() };
}

const page = () => screen.findByRole("heading", { level: 1 });

describe("J and K on an item page", () => {
	test("step through the filtered list the item was opened from", async () => {
		const { router, user } = await renderAt("/");
		await screen.findByText("Item 1");
		await user.keyboard("j{Enter}");
		expect((await page()).textContent).toBe("Page WEB-1");
		await user.keyboard("j");
		expect((await page()).textContent).toBe("Page WEB-3");
		expect(router.state.location.pathname).toBe("/team/browse/WEB-3");
		await user.keyboard("jj");
		expect((await page()).textContent).toBe("Page WEB-5");
		await user.keyboard("kk");
		expect((await page()).textContent).toBe("Page WEB-1");
		await user.keyboard("k");
		expect(router.state.location.pathname).toBe("/team/browse/WEB-1");
	});

	test("step through the board's cards", async () => {
		const { router, user } = await renderAt("/board");
		await user.click(await screen.findByText("Item 3"));
		expect((await page()).textContent).toBe("Page WEB-3");
		await user.keyboard("j");
		expect(router.state.location.pathname).toBe("/team/browse/WEB-5");
	});

	test("do nothing on an item opened from elsewhere, or while typing", async () => {
		const { router, user } = await renderAt("/");
		await user.click(await screen.findByText("Elsewhere"));
		expect((await page()).textContent).toBe("Page WEB-3");
		await user.keyboard("jk");
		expect(router.state.location.pathname).toBe("/team/browse/WEB-3");

		await act(() =>
			router.navigate({
				to: "/$id/browse/$issueId",
				params: { id: "team", issueId: "WEB-3" },
				state: { itemTrail: ["WEB-1", "WEB-3", "WEB-5"] },
			}),
		);
		const input = document.createElement("input");
		document.body.append(input);
		input.focus();
		await user.keyboard("j");
		expect(input.value).toBe("j");
		expect(router.state.location.pathname).toBe("/team/browse/WEB-3");
		input.remove();
	});
});
