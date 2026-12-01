import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "#/test/dom";
import { DueDateProperty } from "./issue-properties";

function renderDueDate(dueDate: string | null) {
	const onChange = mock((_: string | null) => {});
	const view = render(
		<DueDateProperty
			dueDate={dueDate}
			overdue={false}
			disabled={false}
			onChange={onChange}
		/>,
	);
	return { onChange, view, input: screen.getByLabelText("Due date") };
}

const wait = (ms: number) =>
	act(() => new Promise((resolve) => setTimeout(resolve, ms)));

describe("DueDateProperty", () => {
	afterEach(cleanup);

	test("saves a picked date without waiting for the field to lose focus", async () => {
		const { onChange, input } = renderDueDate(null);
		fireEvent.change(input, { target: { value: "2026-12-24" } });
		await wait(450);
		expect(onChange.mock.calls).toEqual([["2026-12-24"]]);
	});

	test("keeps a picked date when the page is left right away", () => {
		const { onChange, input, view } = renderDueDate("2026-12-01");
		fireEvent.change(input, { target: { value: "2026-12-24" } });
		view.unmount();
		expect(onChange.mock.calls).toEqual([["2026-12-24"]]);
	});

	test("saves once for a date typed digit by digit", async () => {
		const { onChange, input } = renderDueDate(null);
		for (const value of [
			"0002-12-24",
			"0020-12-24",
			"0202-12-24",
			"2026-12-24",
		]) {
			fireEvent.change(input, { target: { value } });
		}
		await wait(450);
		expect(onChange.mock.calls).toEqual([["2026-12-24"]]);
	});
});
