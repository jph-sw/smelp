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
});
