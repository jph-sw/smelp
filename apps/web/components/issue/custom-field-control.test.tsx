import { afterEach, describe, expect, mock, test } from "bun:test";
import type { CustomFieldValue } from "@smelp/db";
import type { CustomField } from "#/lib/data/custom-field";
import { mergeCustomFieldValues } from "#/lib/data/custom-field";
import { act, cleanup, fireEvent, render, screen } from "#/test/dom";
import { CustomFieldControl } from "./custom-field-control";

const field = (type: CustomField["type"], name = "Customer"): CustomField => ({
	id: `field-${type}`,
	projectId: "web",
	name,
	type,
	options: [],
	position: 0,
	createdAt: 0,
	updatedAt: 0,
	valueCount: 0,
	optionCounts: {},
});

function renderControl(
	type: CustomField["type"],
	value: CustomFieldValue | null,
	variant: "quiet" | "form" = "quiet",
) {
	const onChange = mock((_: CustomFieldValue | null) => {});
	const view = render(
		<CustomFieldControl
			field={field(type)}
			value={value}
			members={[]}
			variant={variant}
			onChange={onChange}
		/>,
	);
	return { onChange, view, input: screen.getByLabelText("Customer") };
}

const wait = (ms: number) =>
	act(() => new Promise((resolve) => setTimeout(resolve, ms)));

describe("CustomFieldControl", () => {
	afterEach(cleanup);

	test("an unset text field reads Empty and saves trimmed text when left", () => {
		const { onChange, input } = renderControl("text", null);
		expect(input.getAttribute("placeholder")).toBe("Empty");
		fireEvent.change(input, { target: { value: "  Acme " } });
		expect(onChange).not.toHaveBeenCalled();
		fireEvent.blur(input);
		expect(onChange.mock.calls).toEqual([["Acme"]]);
	});

	test("emptying a text field clears it, and leaving it unchanged saves nothing", () => {
		const { onChange, input } = renderControl("text", "Acme");
		fireEvent.blur(input);
		expect(onChange).not.toHaveBeenCalled();
		fireEvent.change(input, { target: { value: "" } });
		fireEvent.blur(input);
		expect(onChange.mock.calls).toEqual([[null]]);
	});

	test("a number field saves a number", () => {
		const { onChange, input } = renderControl("number", null);
		fireEvent.change(input, { target: { value: "4.5" } });
		fireEvent.blur(input);
		expect(onChange.mock.calls).toEqual([[4.5]]);
	});

	test("in the New work item form, every keystroke reports the value", () => {
		const { onChange, input } = renderControl("text", null, "form");
		fireEvent.change(input, { target: { value: "Ac" } });
		expect(onChange.mock.calls).toEqual([["Ac"]]);
	});

	test("a date saves once picked, and its clear button clears it", async () => {
		const { onChange, input } = renderControl("date", null);
		fireEvent.change(input, { target: { value: "2026-12-24" } });
		await wait(450);
		expect(onChange.mock.calls).toEqual([["2026-12-24"]]);

		cleanup();
		const set = renderControl("date", "2026-12-24");
		fireEvent.click(screen.getByLabelText("Clear Customer"));
		expect(set.onChange.mock.calls).toEqual([[null]]);
	});

	test("a checkbox reports true and false", () => {
		const { onChange, input } = renderControl("checkbox", null);
		fireEvent.click(input);
		expect(onChange.mock.calls).toEqual([[true]]);
		cleanup();
		const checked = renderControl("checkbox", true);
		fireEvent.click(checked.input);
		expect(checked.onChange.mock.calls).toEqual([[false]]);
	});
});

describe("mergeCustomFieldValues", () => {
	test("replaces the changed fields, drops cleared ones and keeps the rest", () => {
		expect(
			mergeCustomFieldValues({ a: "x", b: 2, c: true }, { a: "y", b: null }),
		).toEqual({ a: "y", c: true });
	});
});
