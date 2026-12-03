import { afterEach, describe, expect, mock, test } from "bun:test";
import type { IssueCard, tables } from "@smelp/db";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { act, cleanup, render, screen, userEvent, waitFor } from "#/test/dom";
import { IssueItem } from "./issue-item";
import { StateColumn } from "./state-column";
import { useBoardKeyboard } from "./use-board-keyboard";

afterEach(cleanup);

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
	{ id: "doing", name: "Doing", color: "#3b82f6", group: "started" },
	{ id: "done", name: "Done", color: "#22c55e", group: "completed" },
] as tables["state"][];

const card = (id: string, state: string) =>
	({
		id,
		title: `Card ${id}`,
		type: "task",
		state,
		assignee: null,
		priority: "none",
		dueDate: null,
		estimate: null,
		rank: id,
		updatedAt: 0,
	}) as unknown as IssueCard;

const start = [
	card("WEB-1", "todo"),
	card("WEB-2", "todo"),
	card("WEB-3", "doing"),
];

// The board's columns and cards, wired the way the project page wires them.
function Board({
	onMove,
	canMove,
}: {
	onMove: (id: string, state: string) => void;
	canMove: boolean;
}) {
	const [issues, setIssues] = useState(start);
	const columnOf = (state: string) =>
		issues.filter((issue) => issue.state === state).map((issue) => issue.id);
	const keyboard = useBoardKeyboard({
		order: states.flatMap((state) => columnOf(state.id)),
		canMove,
	});
	return (
		<div ref={keyboard.boardRef}>
			{states.map((state) => (
				<StateColumn
					key={state.id}
					state={state}
					cardIds={columnOf(state.id)}
					pinnedCardId={keyboard.pinnedCard}
					renderCard={(id, index) => {
						const issue = issues.find((each) => each.id === id);
						if (!issue) return null;
						return (
							<IssueItem
								issue={issue}
								column={state.id}
								index={index}
								workspaceId="team"
								draggable={canMove}
								states={states}
								onMove={(next) => {
									onMove(id, next);
									setIssues((all) =>
										all.map((each) =>
											each.id === id ? { ...each, state: next } : each,
										),
									);
									keyboard.moved(id, next);
								}}
								moveMenu={keyboard.moveMenu(id)}
							/>
						);
					}}
				/>
			))}
		</div>
	);
}

async function renderBoard(canMove = true) {
	const onMove = mock((_id: string, _state: string) => {});
	const root = createRootRoute({
		component: () => <Board onMove={onMove} canMove={canMove} />,
	});
	const router = createRouter({
		routeTree: root,
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(<RouterProvider router={router} />);
	await screen.findByText("Card WEB-1");
	return { onMove, router, user: userEvent.setup() };
}

const focusedCard = () =>
	document.activeElement
		?.closest("[data-card-id]")
		?.getAttribute("data-card-id");

describe("board keyboard", () => {
	test("J and K move focus card by card, column by column, and stop at the ends", async () => {
		const { user } = await renderBoard();
		await user.keyboard("j");
		expect(focusedCard()).toBe("WEB-1");
		await user.keyboard("jj");
		expect(focusedCard()).toBe("WEB-3");
		await user.keyboard("j");
		expect(focusedCard()).toBe("WEB-3");
		await user.keyboard("kkk");
		expect(focusedCard()).toBe("WEB-1");
	});

	test("Enter opens the focused card", async () => {
		const { router, user } = await renderBoard();
		await user.keyboard("jj{Enter}");
		expect(router.state.location.pathname).toBe("/team/browse/WEB-2");
	});

	test("J twice then S moves the second card to another state, and focus follows it", async () => {
		const { onMove, router, user } = await renderBoard();
		await user.keyboard("jj");
		await user.keyboard("s");
		await screen.findByRole("menuitemradio", { name: "Done" });
		await user.keyboard("{End}{Enter}");
		expect(onMove).toHaveBeenCalledTimes(1);
		expect(onMove).toHaveBeenLastCalledWith("WEB-2", "done");
		expect(router.state.location.pathname).toBe("/");
		await waitFor(() => expect(focusedCard()).toBe("WEB-2"));
		expect(document.activeElement?.tagName).toBe("A");
		expect(
			document
				.querySelector('[data-card-id="WEB-2"]')
				?.getAttribute("data-card-state"),
		).toBe("done");
		await user.keyboard("k");
		expect(focusedCard()).toBe("WEB-3");
	});

	test("Escape closes the state menu and puts focus back on the card", async () => {
		const { onMove, user } = await renderBoard();
		await user.keyboard("js");
		await screen.findByRole("menuitemradio", { name: "Done" });
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(focusedCard()).toBe("WEB-1");
		expect(document.activeElement?.tagName).toBe("A");
		expect(onMove).not.toHaveBeenCalled();
	});

	test("S does nothing without a focused card, while typing, or for guests", async () => {
		const { user } = await renderBoard();
		await user.keyboard("s");
		expect(screen.queryByRole("menu")).toBeNull();
		const input = document.createElement("input");
		document.body.append(input);
		input.focus();
		await user.keyboard("js");
		expect(input.value).toBe("js");
		expect(focusedCard()).toBeUndefined();
		expect(screen.queryByRole("menu")).toBeNull();
		input.remove();
		cleanup();

		const guest = await renderBoard(false);
		await guest.user.keyboard("js");
		expect(focusedCard()).toBe("WEB-1");
		expect(screen.queryByRole("menu")).toBeNull();
	});
});
