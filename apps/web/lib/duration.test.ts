import { describe, expect, test } from "bun:test";
import { daysSince, formatDuration } from "./duration";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("formatDuration", () => {
	test("uses hours under two days and days after", () => {
		expect(formatDuration(10 * 60 * 1000)).toBe("under an hour");
		expect(formatDuration(HOUR)).toBe("1 hour");
		expect(formatDuration(30 * HOUR)).toBe("30 hours");
		expect(formatDuration(2 * DAY)).toBe("2 days");
		expect(formatDuration(5.44 * DAY)).toBe("5.4 days");
	});
});

describe("daysSince", () => {
	test("counts whole days", () => {
		const now = Date.parse("2026-12-03T12:00:00Z");
		expect(daysSince(now - HOUR, now)).toBe("today");
		expect(daysSince(now - DAY, now)).toBe("1 day");
		expect(daysSince(now - 12.5 * DAY, now)).toBe("12 days");
	});
});
