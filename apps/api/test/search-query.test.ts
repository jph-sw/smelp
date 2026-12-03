import { describe, expect, test } from "bun:test";
import { parseSearchQuery } from "../src/lib/search-query";

describe("parseSearchQuery", () => {
	test("splits filters from the text", () => {
		const parsed = parseSearchQuery(
			'login assignee:me state:"In Progress" page',
		);
		expect(parsed.text).toBe("login page");
		expect(parsed.filters.assignee).toEqual(["me"]);
		expect(parsed.filters.state).toEqual(["In Progress"]);
		expect(parsed.errors).toEqual([]);
	});

	test("keeps text exactly as typed when there are no filters", () => {
		expect(parseSearchQuery("a  b").text).toBe("a  b");
		expect(parseSearchQuery("http://x foo:bar").text).toBe("http://x foo:bar");
	});

	test("reads keys and fixed values in any case", () => {
		const parsed = parseSearchQuery("TYPE:Bug Priority:HIGH is:Overdue");
		expect(parsed.filters).toMatchObject({
			type: ["bug"],
			priority: ["high"],
			is: ["overdue"],
		});
	});

	test("an unclosed quote runs to the end", () => {
		expect(parseSearchQuery('label:"needs review').filters.label).toEqual([
			"needs review",
		]);
	});

	test("reports empty and unknown values", () => {
		expect(parseSearchQuery("label: type:x").errors).toEqual([
			"Give label: a value, like label:bug.",
			"type:x isn't one of type:task, type:bug, type:story, type:epic.",
		]);
	});

	test("a minus before a key excludes it; before anything else it's text", () => {
		const parsed = parseSearchQuery(
			"crash -label:bug -bug -foo:bar cycle:none",
		);
		expect(parsed.text).toBe("crash -bug -foo:bar");
		expect(parsed.exclude.label).toEqual(["bug"]);
		expect(parsed.filters.label).toEqual([]);
		expect(parsed.filters.cycle).toEqual(["none"]);
		expect(parseSearchQuery("-bug").text).toBe("-bug");
	});

	test("reads days with an optional comparison", () => {
		const parsed = parseSearchQuery(
			"created:2026-11-01 created:<=2026-11-30 updated:>2026-01-31",
		);
		expect(parsed.filters.created).toEqual([
			{ op: "=", day: "2026-11-01" },
			{ op: "<=", day: "2026-11-30" },
		]);
		expect(parsed.filters.updated).toEqual([{ op: ">", day: "2026-01-31" }]);
		expect(parseSearchQuery("created:2026-02-30 updated:7d").errors).toEqual([
			"created:2026-02-30 isn't a day. Write it as YYYY-MM-DD, optionally after <, <=, > or >=, like created:>=2026-11-01.",
			"updated:7d isn't a day. Write it as YYYY-MM-DD, optionally after <, <=, > or >=, like updated:<2026-11-01.",
		]);
	});
});
