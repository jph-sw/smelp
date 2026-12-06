import { describe, expect, test } from "bun:test";
import { withFilter } from "./search-drilldown";

describe("withFilter", () => {
	test("adds the filter beside the query's own", () => {
		expect(withFilter("type:bug is:open", 'state:"In Progress"')).toBe(
			'type:bug is:open state:"In Progress"',
		);
	});

	test("an empty query becomes the filter alone", () => {
		expect(withFilter("  ", "assignee:none")).toBe("assignee:none");
	});

	test("keeps quoted values whole", () => {
		expect(withFilter('label:"Front end"', "priority:high")).toBe(
			'label:"Front end" priority:high',
		);
	});

	test("wraps a query with OR so the filter applies to both sides", () => {
		expect(withFilter("type:bug OR type:story", "priority:high")).toBe(
			"(type:bug OR type:story) priority:high",
		);
	});

	test("leaves sort: outside the parentheses", () => {
		expect(withFilter("label:a OR label:b sort:-updated", "assignee:me")).toBe(
			"(label:a OR label:b) assignee:me sort:-updated",
		);
	});

	test("an OR inside a quoted value isn't an operator", () => {
		expect(withFilter('label:"this OR that"', "type:bug")).toBe(
			'label:"this OR that" type:bug',
		);
	});
});

describe("withFilter twice", () => {
	test("an OR already in parentheses isn't wrapped again", () => {
		expect(
			withFilter(
				withFilter("type:bug OR type:story", "priority:high"),
				"state:x",
			),
		).toBe("(type:bug OR type:story) priority:high state:x");
	});
});
