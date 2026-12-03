import { describe, expect, test } from "bun:test";
import {
	calendarWeeks,
	itemsByDay,
	shiftAnchor,
	startOfWeek,
} from "./calendar";

describe("calendarWeeks", () => {
	test("a month runs from the Monday before the 1st to the Sunday after the last day", () => {
		// December 2026 starts on a Tuesday and ends on a Thursday.
		const weeks = calendarWeeks("month", "2026-12-15");
		expect(weeks).toHaveLength(5);
		expect(weeks[0]?.[0]).toBe("2026-11-30");
		expect(weeks.at(-1)?.at(-1)).toBe("2027-01-03");
		expect(weeks.every((week) => week.length === 7)).toBe(true);
	});

	test("a month starting on a Monday has no days from the month before", () => {
		const weeks = calendarWeeks("month", "2027-02-10");
		expect(weeks[0]?.[0]).toBe("2027-02-01");
		expect(weeks).toHaveLength(4);
	});

	test("a week is the seven days from its Monday", () => {
		expect(calendarWeeks("week", "2026-12-03")).toEqual([
			[
				"2026-11-30",
				"2026-12-01",
				"2026-12-02",
				"2026-12-03",
				"2026-12-04",
				"2026-12-05",
				"2026-12-06",
			],
		]);
	});
});

test("startOfWeek keeps a Monday and moves a Sunday back six days", () => {
	expect(startOfWeek("2026-11-30")).toBe("2026-11-30");
	expect(startOfWeek("2026-12-06")).toBe("2026-11-30");
});

describe("shiftAnchor", () => {
	test("months step to the 1st, across a year", () => {
		expect(shiftAnchor("month", "2026-12-31", 1)).toBe("2027-01-01");
		expect(shiftAnchor("month", "2026-03-31", -1)).toBe("2026-02-01");
	});

	test("weeks step seven days", () => {
		expect(shiftAnchor("week", "2026-12-29", 1)).toBe("2027-01-05");
	});
});

test("itemsByDay groups items by due date and skips undated ones", () => {
	const byDay = itemsByDay([
		{ id: "A", dueDate: "2026-12-15" },
		{ id: "B", dueDate: null },
		{ id: "C", dueDate: "2026-12-15" },
	]);
	expect(byDay.get("2026-12-15")?.map((item) => item.id)).toEqual(["A", "C"]);
	expect(byDay.size).toBe(1);
});
