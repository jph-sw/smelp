import { afterEach, describe, expect, test } from "bun:test";
import { renderApp } from "#/test/app";
import { cleanup, screen, waitFor, within } from "#/test/dom";
import { workspaceApi } from "./workspace-api";

let api: ReturnType<typeof workspaceApi>;

afterEach(() => {
	cleanup();
	api.restore();
});

const result = (id: string, title: string, updatedAt: number) => ({
	id,
	title,
	projectId: "WEB",
	assignee: null,
	updatedAt,
	rank: id,
	stateName: "Todo",
	stateColor: "#888888",
	stateGroup: "unstarted",
	projectName: "Web",
	projectArchived: false,
	assigneeName: null,
	assigneeImage: null,
	match: { field: "title" },
});

type Saved = {
	id: string;
	workspaceId: string;
	userId: string;
	name: string;
	query: string;
	shared: number;
	createdAt: number;
	updatedAt: number;
	canEdit: boolean;
};

function serve(saved: Saved[] = []) {
	api = workspaceApi(
		{ items: [] },
		{
			"issues/search": () => [
				result("WEB-2", "Crash on save", 2),
				result("WEB-10", "Another crash", 1),
			],
			"savedSearches/find": () => saved,
			"savedSearches/create": (input) => {
				const { shared, ...fields } = input as {
					name: string;
					query: string;
					shared: boolean;
				};
				const created = {
					id: "s-1",
					workspaceId: "team",
					userId: "me",
					shared: shared ? 1 : 0,
					createdAt: 0,
					updatedAt: 0,
					canEdit: true,
					...fields,
				};
				saved.push(created);
				return created;
			},
		},
	);
}

const rowKeys = () =>
	screen
		.getAllByRole("row")
		.slice(1)
		.map((row) => within(row).getAllByRole("cell")[0]?.textContent);

describe("workspace search page", () => {
	test("shows the query's results, sorts them, and saves the search to the sidebar", async () => {
		const saved: Saved[] = [];
		serve(saved);
		const { user, router } = await renderApp(
			"/team/search?q=crash%20type%3Abug",
		);

		await screen.findByText("2 work items");
		expect(api.inputsTo("issues/search")).toContainEqual(
			expect.objectContaining({ workspaceId: "team", query: "crash type:bug" }),
		);
		expect(rowKeys()).toEqual(["WEB-2", "WEB-10"]);

		await user.click(screen.getByRole("link", { name: "Key" }));
		await waitFor(() => expect(rowKeys()).toEqual(["WEB-2", "WEB-10"]));
		expect(router.state.location.search).toMatchObject({ order: "key" });
		await user.click(screen.getByRole("link", { name: /Key/ }));
		await waitFor(() => expect(rowKeys()).toEqual(["WEB-10", "WEB-2"]));

		await user.click(screen.getByRole("button", { name: "Save search" }));
		await user.type(screen.getByLabelText("Name"), "Bug crashes");
		await user.click(
			within(screen.getByRole("dialog")).getByRole("button", {
				name: "Save search",
			}),
		);
		await waitFor(() =>
			expect(api.inputsTo("savedSearches/create")).toEqual([
				{
					workspaceId: "team",
					name: "Bug crashes",
					query: "crash type:bug",
					shared: false,
				},
			]),
		);
		const sidebar = await screen.findByRole("list", { name: "Saved searches" });
		expect(within(sidebar).getByText("Bug crashes")).toBeTruthy();
		expect(
			await screen.findByRole("heading", { name: "Bug crashes" }),
		).toBeTruthy();
	});

	test("a saved search in the sidebar opens its query", async () => {
		serve([
			{
				id: "s-2",
				workspaceId: "team",
				userId: "someone-else",
				name: "Team crashes",
				query: "crash is:open",
				shared: 1,
				createdAt: 0,
				updatedAt: 0,
				canEdit: false,
			},
		]);
		const { user, router } = await renderApp("/team/search");
		const link = await screen.findByRole("link", { name: /Team crashes/ });
		expect(link.textContent).toContain("Shared search:");
		await user.click(link);
		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/team/search"),
		);
		expect(router.state.location.search).toEqual({ q: "crash is:open" });
		await screen.findByText("2 work items");
		expect(
			screen.getByRole<HTMLInputElement>("searchbox", { name: "Search query" })
				.value,
		).toBe("crash is:open");
	});
});
