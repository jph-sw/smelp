import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "#/test/dom";
import { BlockedMarker } from "./blocked-marker";

afterEach(cleanup);

test("shows nothing when nothing blocks the item", () => {
	const { container } = render(<BlockedMarker blockers={[]} />);
	expect(container.textContent).toBe("");
});

test("names every blocker to screen readers and shows the first", () => {
	render(
		<BlockedMarker
			blockers={[
				{ id: "ABC-1", title: "Schema" },
				{ id: "ABC-2", title: "API" },
				{ id: "ABC-3", title: "Docs" },
			]}
		/>,
	);
	const label = "Blocked by ABC-1 (Schema), ABC-2 (API) and ABC-3 (Docs)";
	expect(screen.getByText(label).className).toContain("sr-only");
	expect(screen.getByTitle(label).textContent).toContain("ABC-1 +2");
});
