import { describe, expect, test } from "bun:test";
import { formatMinutes, parseDuration } from "./work-time";

describe("parseDuration", () => {
	test.each([
		["1h 30m", 90],
		["1h30m", 90],
		["1.5h", 90],
		["1,5h", 90],
		["45m", 45],
		["45", 45],
		["2H", 120],
		["1d", 480],
		["1w 1d", 2880],
		[" 3h ", 180],
		["0.01h", 1],
	])("%p is %p minutes", (text, minutes) => {
		expect(parseDuration(text)).toBe(minutes);
	});

	test.each(["", "0", "0h", "h", "1x", "1h foo", "-1h", "1.h", "abc"])(
		"%p isn't a duration",
		(text) => {
			expect(parseDuration(text)).toBeNull();
		},
	);
});

describe("formatMinutes", () => {
	test.each([
		[45, "45m"],
		[60, "1h"],
		[90, "1h 30m"],
		[600, "10h"],
	])("%p minutes reads %p", (minutes, text) => {
		expect(formatMinutes(minutes)).toBe(text);
	});
});
