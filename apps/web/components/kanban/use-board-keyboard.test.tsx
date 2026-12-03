import { afterEach, describe, expect, mock, test } from "bun:test";
import type { IssueCard, ProjectMember, tables } from "@smelp/db";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { act, cleanup, render, screen, userEvent, waitFor } from "#/test/dom";
import { CardFieldMenus } from "./card-field-menus";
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

const members = [
	{ userId: "ada", displayName: "Ada", fullName: "Ada Lovelace" },
	{ userId: "grace", displayName: "Grace", fullName: "Grace Hopper" },
] as ProjectMember[];

type Changes = { assignee?: string | null; priority?: string };

const start = [
	card("WEB-1", "todo"),
	card("WEB-2", "todo"),
	card("WEB-3", "doing"),
];

// The board's columns and cards, wired the way the project page wires them.
function Board({
	onMove,
	onChange,
	canMove,
}: {
	onMove: (id: string, state: string) => void;
	onChange: (id: string, changes: Changes) => void;
	canMove: boolean;
}) {
	const [issues, setIssues] = useState(start);
	const columnOf = (state: string) =>
		issues.filter((issue) => issue.state === state).map((issue) => issue.id);
	const change = (id: string, changes: Changes) => {
		onChange(id, changes);
		setIssues((all) =>
			all.map((each) =>
				each.id === id ? ({ ...each, ...changes } as IssueCard) : each,
			),
		);
	};
	const keyboard = useBoardKeyboard({
		order: states.flatMap((state) => columnOf(state.id)),
		canMove,
		onAssignToMe: (id) => change(id, { assignee: "grace" }),
	});
	return (
		<div ref={keyboard.boardRef}>
			{canMove && (
				<CardFieldMenus
					menus={keyboard.fieldMenus}
					issue={(id) => issues.find((each) => each.id === id)}
					members={members}
					labels={[]}
					currentUserId="grace"
					onChange={change}
				/>
			)}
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
								assignee={members.find(
									(member) => member.userId === issue.assignee,
								)}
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
	const onChange = mock((_id: string, _changes: Changes) => {});
	const root = createRootRoute({
		component: () => (
			<Board onMove={onMove} onChange={onChange} canMove={canMove} />
		),
	});
	const router = createRouter({
		routeTree: root,
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(<RouterProvider router={router} />);
	await screen.findByText("Card WEB-1");
	return { onMove, onChange, router, user: userEvent.setup() };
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

	test("J then A opens the focused card's assignee menu, and a member picked by keyboard is assigned", async () => {
		const { onChange, user } = await renderBoard();
		await user.keyboard("jja");
		await screen.findByRole("menuitemradio", { name: "Ada" });
		expect(screen.getByRole("menu").textContent).toContain("Assign WEB-2 to");
		// Unassigned, then you, then everyone else by name.
		await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenLastCalledWith("WEB-2", { assignee: "ada" });
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(focusedCard()).toBe("WEB-2");
		expect(screen.getByLabelText("Assigned to Ada")).toBeTruthy();
	});

	test("J then P changes the focused card's priority", async () => {
		const { onChange, user } = await renderBoard();
		await user.keyboard("jp");
		await screen.findByRole("menuitemradio", { name: /Urgent/ });
		await user.keyboard("{End}{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("WEB-1", { priority: "urgent" });
		await waitFor(() => expect(focusedCard()).toBe("WEB-1"));
	});

	test("J then I assigns the focused card to me without a menu", async () => {
		const { onChange, user } = await renderBoard();
		await user.keyboard("ji");
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenLastCalledWith("WEB-1", { assignee: "grace" });
		expect(screen.queryByRole("menu")).toBeNull();
		expect(screen.getByLabelText("Assigned to Grace")).toBeTruthy();
	});

	test("A, P, L and I do nothing without a focused card or for guests", async () => {
		const { onChange, user } = await renderBoard();
		await user.keyboard("apli");
		expect(screen.queryByRole("menu")).toBeNull();
		expect(onChange).not.toHaveBeenCalled();
		cleanup();

		const guest = await renderBoard(false);
		await guest.user.keyboard("japli");
		expect(focusedCard()).toBe("WEB-1");
		expect(screen.queryByRole("menu")).toBeNull();
		expect(guest.onChange).not.toHaveBeenCalled();
	});
});
