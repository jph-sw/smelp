import { describe, expect, test } from "bun:test";
import type { Label } from "#/lib/data/label";
import { labelLookup, labelsOf } from "./label-chips";

const labels = ["bug", "docs", "ui"].map((id) => ({ id, name: id })) as Label[];

describe("labelLookup", () => {
	test("finds an item's labels in the project's order, like labelsOf", () => {
		const lookup = labelLookup(labels);
		for (const ids of [["ui", "bug"], ["docs"], [], ["gone", "ui"]]) {
			expect(lookup(ids)).toEqual(labelsOf(labels, ids));
		}
		expect(lookup(["ui", "bug"]).map((label) => label.id)).toEqual([
			"bug",
			"ui",
		]);
	});
});
