import { afterEach, describe, expect, mock, test } from "bun:test";
import type { tables } from "@smelp/db";
import { useState } from "react";
import { cleanup, render, screen, userEvent } from "#/test/dom";
import { StateColumn, sumPoints } from "./state-column";

const state = {
	id: "state-1",
	name: "In Progress",
	color: "#000000",
} as tables["state"];

const addButton = () =>
	screen.queryByRole("button", { name: "Add work item to In Progress" });

describe("StateColumn add button", () => {
	afterEach(cleanup);

	test("starts a work item from an expanded column", async () => {
		const onCreate = mock(() => {});
		render(<StateColumn state={state} onCreate={onCreate} />);
		await userEvent.setup().click(addButton() as HTMLElement);
		expect(onCreate).toHaveBeenCalledTimes(1);
	});

	test("comes before the collapse toggle in tab order", () => {
		render(
			<StateColumn
				state={state}
				onCreate={() => {}}
				onToggleCollapsed={() => {}}
			/>,
		);
		expect(
			screen.getAllByRole("button").map((b) => b.getAttribute("aria-label")),
		).toEqual(["Add work item to In Progress", "Collapse In Progress"]);
	});

	test("is absent from a collapsed column and without onCreate", () => {
		const { rerender } = render(
			<StateColumn state={state} collapsed onCreate={() => {}} />,
		);
		expect(addButton()).toBeNull();
		rerender(<StateColumn state={state} />);
		expect(addButton()).toBeNull();
	});
});

function Card({ id }: { id: string }) {
	const [open, setOpen] = useState(false);
	return (
		<button type="button" aria-expanded={open} onClick={() => setOpen(true)}>
			{id}
		</button>
	);
}

describe("StateColumn cards", () => {
	afterEach(cleanup);

	test("a short column's card keeps its own state when the card above leaves", async () => {
		const renderCard = (id: string) => <Card id={id} />;
		const { rerender } = render(
			<StateColumn
				state={state}
				cardIds={["A-1", "A-2"]}
				renderCard={renderCard}
			/>,
		);
		await userEvent.setup().click(screen.getByRole("button", { name: "A-1" }));
		rerender(
			<StateColumn state={state} cardIds={["A-2"]} renderCard={renderCard} />,
		);
		expect(
			screen.getByRole("button", { name: "A-2" }).getAttribute("aria-expanded"),
		).toBe("false");
	});
});

describe("StateColumn header", () => {
	afterEach(cleanup);

	test("shows the point total next to the count", () => {
		render(<StateColumn state={state} cardIds={["A-1", "A-2"]} points={5} />);
		expect(screen.getByText("2")).toBeTruthy();
		expect(screen.getByText("5 pts")).toBeTruthy();
	});

	test("hides the point total when no card has an estimate", () => {
		render(<StateColumn state={state} cardIds={["A-1"]} />);
		expect(screen.queryByText(/pts/)).toBeNull();
	});

	test("flags a column over its WIP limit in words, not only colour", () => {
		const limited = { ...state, wipLimit: 2 };
		const { rerender } = render(
			<StateColumn state={limited} cardIds={["A-1", "A-2"]} />,
		);
		expect(screen.getByText("2 / 2")).toBeTruthy();
		expect(screen.queryByText(/over the WIP limit/)).toBeNull();

		rerender(<StateColumn state={limited} cardIds={["A-1", "A-2", "A-3"]} />);
		const count = screen.getByTitle("3 work items, over the WIP limit of 2");
		expect(count.textContent).toBe("3 / 2, over the WIP limit");
	});
});

describe("sumPoints", () => {
	const estimates: Record<string, number | null> = {
		a: 0.1,
		b: 0.2,
		c: null,
	};
	const estimateOf = (id: string) => estimates[id];

	test("adds up the estimates it has", () => {
		expect(sumPoints(["a", "b", "c"], estimateOf)).toBe(0.3);
	});

	test("is null when no card has an estimate", () => {
		expect(sumPoints(["c"], estimateOf)).toBeNull();
		expect(sumPoints([], estimateOf)).toBeNull();
	});
});
