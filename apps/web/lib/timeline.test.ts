import { describe, expect, test } from "bun:test";
import {
	moduleSpan,
	placeSpan,
	tickLabel,
	timelineRange,
	timelineTicks,
} from "./timeline";

const at = (day: string) => new Date(`${day}T12:00:00`).getTime();

describe("moduleSpan", () => {
	test("has no bar without a target date", () => {
		expect(
			moduleSpan(
				{ id: "m", targetDate: null, createdAt: at("2026-01-01") },
				[],
			),
		).toBeNull();
	});

	test("starts at the earliest of the module and its items", () => {
		const module = {
			id: "m",
			targetDate: "2026-03-01",
			createdAt: at("2026-02-01"),
		};
		expect(
			moduleSpan(module, [
				{ moduleId: "m", createdAt: at("2026-01-15") },
				{ moduleId: "other", createdAt: at("2025-01-01") },
				{ moduleId: null, createdAt: at("2025-01-01") },
			]),
		).toEqual({ start: "2026-01-15", end: "2026-03-01" });
	});

	test("a target before the start makes a one-day bar", () => {
		expect(
			moduleSpan(
				{ id: "m", targetDate: "2026-01-01", createdAt: at("2026-02-01") },
				[],
			),
		).toEqual({ start: "2026-01-01", end: "2026-01-01" });
	});
});

describe("timelineRange", () => {
	const spans = [{ start: "2026-02-10", end: "2026-03-20" }];

	test("pads to whole weeks starting on Monday", () => {
		// 2026-02-10 is a Tuesday; the Monday before the week before is 2026-02-02.
		expect(timelineRange(spans, "2026-02-15", "week")).toEqual({
			start: "2026-02-02",
			end: "2026-03-29",
		});
	});

	test("pads to whole months", () => {
		expect(timelineRange(spans, "2026-02-15", "month")).toEqual({
			start: "2026-01-01",
			end: "2026-04-30",
		});
	});

	test("pads to whole quarters and takes in today", () => {
		expect(timelineRange(spans, "2026-08-01", "quarter")).toEqual({
			start: "2025-10-01",
			end: "2026-12-31",
		});
	});

	test("crosses a year end", () => {
		expect(
			timelineRange(
				[{ start: "2026-01-05", end: "2026-12-20" }],
				"2026-06-01",
				"month",
			),
		).toEqual({ start: "2025-12-01", end: "2027-01-31" });
	});
});

describe("ticks and placement", () => {
	test("one tick per month, offset in days", () => {
		const ticks = timelineTicks(
			{ start: "2026-01-01", end: "2026-03-31" },
			"month",
		);
		expect(ticks).toEqual([
			{ day: "2026-01-01", offset: 0 },
			{ day: "2026-02-01", offset: 31 },
			{ day: "2026-03-01", offset: 59 },
		]);
	});

	test("one tick per week", () => {
		expect(
			timelineTicks({ start: "2026-02-02", end: "2026-02-22" }, "week").map(
				(tick) => tick.offset,
			),
		).toEqual([0, 7, 14]);
	});

	test("a span covers its first and last day", () => {
		expect(
			placeSpan(
				{ start: "2026-01-01", end: "2026-03-31" },
				{ start: "2026-01-05", end: "2026-01-18" },
			),
		).toEqual({ offset: 4, length: 14 });
	});

	test("quarters are labelled by number", () => {
		expect(tickLabel("2026-10-01", "quarter")).toBe("Q4 2026");
	});
});
