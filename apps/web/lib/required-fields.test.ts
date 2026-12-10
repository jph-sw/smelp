import { describe, expect, test } from "bun:test";
import {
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
