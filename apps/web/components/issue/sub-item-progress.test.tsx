import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "#/test/dom";
import { SubItemProgress } from "./sub-item-progress";

afterEach(cleanup);

test("shows nothing for an item without sub-items", () => {
	const { container } = render(<SubItemProgress progress={null} />);
	expect(container.textContent).toBe("");
});

test("shows done of total, spelled out for screen readers", () => {
	render(<SubItemProgress progress={{ done: 2, total: 5 }} />);
	const label = "2 of 5 sub-items done";
	expect(screen.getByText(label).className).toContain("sr-only");
	expect(screen.getByTitle(label).textContent).toContain("2/5");
});
