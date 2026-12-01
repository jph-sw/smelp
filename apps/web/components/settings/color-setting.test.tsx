import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "#/test/dom";
import { ColorSetting } from "./color-setting";

function renderColor() {
	const onSave = mock((_: string) => {});
	const view = render(
		<ColorSetting label="Bug color" value="#ff0000" onSave={onSave} />,
	);
	return { onSave, view, input: screen.getByLabelText("Bug color") };
}

const wait = (ms: number) =>
	act(() => new Promise((resolve) => setTimeout(resolve, ms)));

describe("ColorSetting", () => {
	afterEach(cleanup);

	test("saves the last colour picked once the picker settles", async () => {
		const { onSave, input } = renderColor();
		fireEvent.change(input, { target: { value: "#00ff00" } });
		fireEvent.change(input, { target: { value: "#0000ff" } });
		expect(onSave).not.toHaveBeenCalled();
		await wait(450);
		expect(onSave.mock.calls).toEqual([["#0000ff"]]);
	});

	test("saves a picked colour when the page is left before it settles", () => {
		const { onSave, input, view } = renderColor();
		fireEvent.change(input, { target: { value: "#00ff00" } });
		view.unmount();
		expect(onSave.mock.calls).toEqual([["#00ff00"]]);
	});

	test("doesn't save when the colour ends where it started", async () => {
		const { onSave, input } = renderColor();
		fireEvent.change(input, { target: { value: "#00ff00" } });
		fireEvent.change(input, { target: { value: "#ff0000" } });
		fireEvent.blur(input);
		expect(onSave).not.toHaveBeenCalled();
	});
});
