import { describe, expect, test } from "bun:test";
import { isReleaseOverdue, type Release } from "./release";

const release = (fields: Partial<Release>): Release => ({
	id: "r1",
	projectId: "P",
	name: "1.0",
	description: "",
	startDate: null,
	releaseDate: null,
	status: "unreleased",
	position: 0,
	createdAt: 0,
	createdBy: null,
	updatedAt: 0,
	...fields,
});

describe("isReleaseOverdue", () => {
	test("an unreleased release is overdue once its day has passed", () => {
		expect(
			isReleaseOverdue(release({ releaseDate: "2026-12-05" }), "2026-12-06"),
		).toBe(true);
		expect(
			isReleaseOverdue(release({ releaseDate: "2026-12-06" }), "2026-12-06"),
		).toBe(false);
	});

	test("a release without a date, released or archived, is never overdue", () => {
		expect(isReleaseOverdue(release({}), "2026-12-06")).toBe(false);
		for (const status of ["released", "archived"] as const) {
			expect(
				isReleaseOverdue(
					release({ status, releaseDate: "2026-01-01" }),
					"2026-12-06",
				),
			).toBe(false);
		}
	});
});
