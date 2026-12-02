import { describe, expect, test } from "bun:test";
import "#/test/dom";
import { QueryClient } from "@tanstack/react-query";
import { invalidateItemChange } from "./issue";

const cachedKeys = [
	["issue", "a"],
	["issue", "b"],
	["activity", "a"],
	["activity", "b"],
	["my-issues", "team"],
	["modules", "p1"],
	["module", "m1"],
	["cycles", "p1"],
	["cycle", "c1"],
	["issues", "p1"],
];

// Each query is cached with no page open on it, like the item page while the
// board is on screen.
async function cache() {
	const queryClient = new QueryClient();
	const fetched: string[] = [];
	for (const queryKey of cachedKeys)
		await queryClient.prefetchQuery({
			queryKey,
			queryFn: () => {
				fetched.push(queryKey.join("/"));
				return [];
			},
		});
	fetched.length = 0;
	const stale = () =>
		queryClient
			.getQueryCache()
			.getAll()
			.filter((query) => query.state.isInvalidated)
			.map((query) => query.queryKey.join("/"))
			.sort();
	return { queryClient, fetched, stale };
}

describe("invalidateItemChange", () => {
	test("refetches the item's page, its activity and My work at once, and marks progress stale", async () => {
		const { queryClient, fetched, stale } = await cache();
		await invalidateItemChange(queryClient, { projectId: "p1", issueId: "a" });
		expect(fetched.sort()).toEqual(["activity/a", "issue/a", "my-issues/team"]);
		expect(stale()).toEqual([
			"cycle/c1",
			"cycles/p1",
			"module/m1",
			"modules/p1",
		]);
	});

	test("refetches every cached item page when the changed items aren't known", async () => {
		const { queryClient, fetched } = await cache();
		await invalidateItemChange(queryClient, { projectId: "p1" });
		expect(fetched.sort()).toEqual([
			"activity/a",
			"activity/b",
			"issue/a",
			"issue/b",
			"my-issues/team",
		]);
	});
});
