import { describe, expect, test } from "bun:test";
import {
	lackingByField,
	missingRequiredFields,
	type RequiredFieldItem,
	requiredFieldsOf,
} from "./required-fields";

const blank: RequiredFieldItem = {
	assignee: null,
	estimate: null,
	dueDate: null,
	priority: "none",
	labelIds: [],
	description: "",
	cycleId: null,
	moduleId: null,
};

describe("requiredFieldsOf", () => {
	test("reads the stored list in canonical order", () => {
		expect(
			requiredFieldsOf({ requiredFields: '["estimate","assignee","nope"]' }),
		).toEqual(["assignee", "estimate"]);
	});

	test("asks for nothing when the list is missing or broken", () => {
		expect(requiredFieldsOf(undefined)).toEqual([]);
		expect(requiredFieldsOf({})).toEqual([]);
		expect(requiredFieldsOf({ requiredFields: "{" })).toEqual([]);
	});
});

describe("missingRequiredFields", () => {
	test("names every field a blank item lacks", () => {
		expect(
			missingRequiredFields(
				["assignee", "estimate", "priority", "label", "description"],
				blank,
			),
		).toEqual(["assignee", "estimate", "priority", "label", "description"]);
	});

	test("counts a zero estimate and any priority but none as set", () => {
		expect(
			missingRequiredFields(["estimate", "priority"], {
				...blank,
				estimate: 0,
				priority: "low",
			}),
		).toEqual([]);
	});

	test("leaves an unknown description to whoever knows it", () => {
		const { description: _, ...card } = blank;
		expect(missingRequiredFields(["description"], card)).toEqual([]);
		expect(
			missingRequiredFields(["description"], { ...blank, description: "  " }),
		).toEqual(["description"]);
	});
});

describe("lackingByField", () => {
	test("names, per field, the items that lack it", () => {
		const items = [
			{ ...blank, id: "A-1", assignee: "u1" },
			{ ...blank, id: "A-2", estimate: 3 },
		];
		expect(
			Object.fromEntries(
				lackingByField(["assignee", "estimate", "priority"], items),
			),
		).toEqual({
			assignee: ["A-2"],
			estimate: ["A-1"],
			priority: ["A-1", "A-2"],
		});
	});

	test("leaves out fields every item has, and the description", () => {
		const items = [{ ...blank, id: "A-1", assignee: "u1" }];
		expect(lackingByField(["assignee", "description"], items).size).toBe(0);
	});
});
