import { afterEach, describe, expect, mock, test } from "bun:test";
import type { tables } from "@smelp/db";
import { useState } from "react";
import { cleanup, render, screen, userEvent } from "#/test/dom";
import { StateColumn } from "./state-column";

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
