import { describe, expect, test } from "bun:test";
import {
	nextSearchSort,
	parseSearchSort,
	sortSearchResults,
} from "./search-results-sort";

const result = (
	id: string,
	overrides: Partial<{
		title: string;
		projectName: string;
		stateName: string;
		stateGroup: string;
		assigneeName: string | null;
		updatedAt: number;
	}> = {},
) => ({
	id,
	title: id,
	projectName: "Web",
	stateName: "Todo",
	stateGroup: "unstarted",
	assigneeName: null,
	updatedAt: 0,
	...overrides,
});

describe("search results sort", () => {
	test("keeps the server's order without a sort", () => {
		const results = [result("WEB-2"), result("WEB-10"), result("WEB-1")];
		expect(sortSearchResults(results, undefined).map((r) => r.id)).toEqual([
			"WEB-2",
			"WEB-10",
			"WEB-1",
		]);
	});

	test("orders keys by their number, either way", () => {
		const results = [result("WEB-10"), result("WEB-2"), result("API-3")];
		expect(sortSearchResults(results, "key").map((r) => r.id)).toEqual([
			"API-3",
			"WEB-2",
			"WEB-10",
		]);
		expect(sortSearchResults(results, "-key").map((r) => r.id)).toEqual([
			"WEB-10",
			"WEB-2",
			"API-3",
		]);
	});

	test("orders states by their group and leaves no assignee last", () => {
		const results = [
			result("A-1", { stateName: "Done", stateGroup: "completed" }),
			result("A-2", { stateName: "Backlog", stateGroup: "backlog" }),
			result("A-3", { stateName: "Doing", stateGroup: "started" }),
		];
		expect(sortSearchResults(results, "state").map((r) => r.id)).toEqual([
			"A-2",
			"A-3",
			"A-1",
		]);
		const people = [
			result("B-1"),
			result("B-2", { assigneeName: "Zed" }),
			result("B-3", { assigneeName: "Ada" }),
		];
		expect(sortSearchResults(people, "-assignee").map((r) => r.id)).toEqual([
			"B-2",
			"B-3",
			"B-1",
		]);
	});

	test("cycles a column's sort and rejects unknown ones", () => {
		expect(nextSearchSort(undefined, "title")).toBe("title");
		expect(nextSearchSort("title", "title")).toBe("-title");
		expect(nextSearchSort("-title", "title")).toBeUndefined();
		expect(nextSearchSort(undefined, "updated")).toBe("-updated");
		expect(parseSearchSort("-project")).toBe("-project");
		expect(parseSearchSort("rank")).toBeUndefined();
	});
});
