import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "#/test/dom";
import { CycleForm, type CycleValues } from "./cycle-form";

function renderForm(initial?: CycleValues) {
	const onSubmit = mock((_: CycleValues) => {});
	render(
		<CycleForm
			initial={initial}
			submitLabel="Create cycle"
			isPending={false}
			onSubmit={onSubmit}
		/>,
	);
	return {
		onSubmit,
		name: screen.getByLabelText("Name"),
		start: screen.getByLabelText("Start"),
		end: screen.getByLabelText("End"),
		submit: screen.getByRole("button", { name: "Create cycle" }),
	};
}

describe("CycleForm", () => {
	afterEach(cleanup);

	test("submits a cycle up to 366 days within 1970–2100", () => {
		const { onSubmit, name, start, end, submit } = renderForm();
		fireEvent.change(name, { target: { value: "Leap year" } });
		fireEvent.change(start, { target: { value: "2024-01-01" } });
		fireEvent.change(end, { target: { value: "2024-12-31" } });

		expect(submit.hasAttribute("disabled")).toBe(false);
		expect(screen.queryByRole("alert")).toBeNull();
		expect(start.getAttribute("min")).toBe("1970-01-01");
		expect(start.getAttribute("max")).toBe("2100-12-31");
		expect(end.getAttribute("min")).toBe("2024-01-01");
		expect(end.getAttribute("max")).toBe("2024-12-31");

		fireEvent.click(submit);
		expect(onSubmit.mock.calls).toEqual([
			[
				{
					name: "Leap year",
					startDate: "2024-01-01",
					endDate: "2024-12-31",
					goal: "",
				},
			],
		]);
	});

	test("blocks and explains cycles longer than 366 days", () => {
		const { onSubmit, name, start, end, submit } = renderForm();
		fireEvent.change(name, { target: { value: "Too long" } });
		fireEvent.change(start, { target: { value: "2026-01-01" } });
		fireEvent.change(end, { target: { value: "2027-01-02" } });

		expect(submit.hasAttribute("disabled")).toBe(true);
		expect(end.getAttribute("aria-invalid")).toBe("true");
		expect(screen.getByRole("alert").textContent).toBe(
			"A cycle can't be longer than 366 days.",
		);

		fireEvent.submit(submit.closest("form") as HTMLFormElement);
		expect(onSubmit.mock.calls).toEqual([]);

		fireEvent.change(end, { target: { value: "2027-01-01" } });
		expect(submit.hasAttribute("disabled")).toBe(false);
		expect(screen.queryByRole("alert")).toBeNull();
	});

	test("blocks and explains out-of-range years", () => {
		const { onSubmit, name, start, end, submit } = renderForm();
		fireEvent.change(name, { target: { value: "Millennia" } });
		fireEvent.change(start, { target: { value: "0001-01-01" } });
		fireEvent.change(end, { target: { value: "9999-12-31" } });

		expect(submit.hasAttribute("disabled")).toBe(true);
		expect(start.getAttribute("aria-invalid")).toBe("true");
		expect(end.getAttribute("aria-invalid")).toBe("true");
		expect(screen.getByRole("alert").textContent).toBe(
			"Use dates between 1970 and 2100.",
		);

		fireEvent.submit(submit.closest("form") as HTMLFormElement);
		expect(onSubmit.mock.calls).toEqual([]);
	});

	test("blocks and explains when end is before start", () => {
		const { onSubmit, name, start, end, submit } = renderForm();
		fireEvent.change(name, { target: { value: "Backwards" } });
		fireEvent.change(start, { target: { value: "2026-05-10" } });
		fireEvent.change(end, { target: { value: "2026-05-01" } });

		expect(submit.hasAttribute("disabled")).toBe(true);
		expect(end.getAttribute("aria-invalid")).toBe("true");
		expect(screen.getByRole("alert").textContent).toBe(
			"The cycle can't end before it starts.",
		);

		fireEvent.submit(submit.closest("form") as HTMLFormElement);
		expect(onSubmit.mock.calls).toEqual([]);
	});
});
