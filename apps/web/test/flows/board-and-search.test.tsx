import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { RpcError, type RpcHandler, renderApp } from "#/test/app";
import { cleanup, screen, waitFor } from "#/test/dom";
import { type FakeIssue, workItem, workspaceApi } from "./workspace-api";

let server: { items: FakeIssue[] };
let api: ReturnType<typeof workspaceApi>;

const serve = (overrides: Record<string, RpcHandler> = {}) => {
	api = workspaceApi(server, overrides);
};

beforeEach(() => {
	server = {
		items: [
			workItem("WEB-1", { title: "Fix login" }),
			workItem("WEB-2", { title: "Ship the release", state: "done" }),
		],
	};
});

afterEach(() => {
	cleanup();
	api.restore();
});

async function openBoard(search = "") {
	const app = await renderApp(`/team/projects/WEB${search}`);
	await screen.findByRole("searchbox", { name: "Search work items" });
	return app;
}

const cardShown = (title: string) => screen.queryByText(title) !== null;

describe("board filters", () => {
	test("typing a search narrows the board and keeps it in the address", async () => {
		serve();
		const { user, router } = await openBoard();
		await user.type(
			screen.getByRole("searchbox", { name: "Search work items" }),
			"ship",
		);

		await waitFor(() =>
			expect(router.state.location.search).toEqual({ q: "ship" }),
		);
		expect(cardShown("Ship the release")).toBe(true);
		expect(cardShown("Fix login")).toBe(false);
		expect(screen.getByText("1 of 2 work items")).toBeTruthy();
	});

	test("a state filter narrows the board, and Clear shows everything again", async () => {
		serve();
		const { user, router } = await openBoard();
		await user.click(screen.getByRole("combobox", { name: "Filter by state" }));
		await user.click(await screen.findByRole("option", { name: "Done" }));

		await waitFor(() =>
			expect(router.state.location.search).toEqual({ state: "done" }),
		);
		expect(cardShown("Fix login")).toBe(false);
		expect(cardShown("Ship the release")).toBe(true);

		await user.click(screen.getByRole("button", { name: "Clear" }));
		await waitFor(() => expect(router.state.location.search).toEqual({}));
		expect(cardShown("Fix login")).toBe(true);
		expect(cardShown("Ship the release")).toBe(true);
	});

	test("filters in a shared link apply when the board opens", async () => {
		serve();
		await openBoard("?state=todo&q=login");
		expect(cardShown("Fix login")).toBe(true);
		expect(cardShown("Ship the release")).toBe(false);
		expect(
			screen.getByRole<HTMLInputElement>("searchbox", {
				name: "Search work items",
			}).value,
		).toBe("login");
	});
});

describe("exporting", () => {
	const submitted: { action: string; method: string; keys: string | null }[] =
		[];
	const submit = HTMLFormElement.prototype.submit;
	beforeEach(() => {
		submitted.length = 0;
		HTMLFormElement.prototype.submit = function (this: HTMLFormElement) {
			submitted.push({
				action: new URL(this.action).pathname,
				method: this.method,
				keys: new FormData(this).get("keys") as string | null,
			});
		};
	});
	afterEach(() => {
		HTMLFormElement.prototype.submit = submit;
	});

	test("a filtered board downloads what it shows, or every item", async () => {
		serve();
		const { user } = await openBoard("?q=ship");
		await user.click(screen.getByRole("button", { name: "Export" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Shown items as CSV" }),
		);
		await user.click(screen.getByRole("button", { name: "Export" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "All items as JSON" }),
		);
		await user.click(screen.getByRole("button", { name: "Export" }));
		await user.click(
			await screen.findByRole("menuitem", {
				name: "Shown items as Markdown (zip)",
			}),
		);

		expect(submitted).toEqual([
			{ action: "/api/projects/WEB/export/csv", method: "post", keys: "WEB-2" },
			{ action: "/api/projects/WEB/export/json", method: "get", keys: null },
			{ action: "/api/projects/WEB/export/md", method: "post", keys: "WEB-2" },
		]);
	});

	test("the whole project downloads as one JSON file", async () => {
		serve();
		const { user } = await openBoard("?q=ship");
		await user.click(screen.getByRole("button", { name: "Export" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Whole project (JSON)" }),
		);
		expect(submitted).toEqual([
			{ action: "/api/projects/WEB/full-export", method: "get", keys: null },
		]);
	});

	test("an unfiltered board offers the whole project only", async () => {
		serve();
		const { user } = await openBoard();
		await user.click(screen.getByRole("button", { name: "Export" }));
		expect(
			(await screen.findAllByRole("menuitem")).map((item) => item.textContent),
		).toEqual([
			"Work items as CSV",
			"Work items as JSON",
			"Work items as Markdown (zip)",
			"Whole project (JSON)",
		]);
	});
});

const result = (issue: FakeIssue) => ({
	id: issue.id,
	title: issue.title,
	stateName: "Done",
	stateColor: "#00aa00",
	projectName: "Web",
	projectArchived: false,
	assigneeName: null,
	assigneeImage: null,
});

const headerSearch = () =>
	screen.getByRole("combobox", { name: "Search work items" });

describe("header search", () => {
	test("a match opens its work item", async () => {
		serve({
			"issues/search": (input) => {
				const { query } = input as { query: string };
				return server.items
					.filter((item) => item.title.toLowerCase().includes(query))
					.map(result);
			},
		});
		const { user, router } = await openBoard();
		await user.type(headerSearch(), "release");

		const option = await screen.findByRole("option", {
			name: /Ship the release/,
		});
		expect(api.inputsTo("issues/search")).toContainEqual({
			workspaceId: "team",
			query: "release",
			today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
		});
		await user.click(option);
		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/team/browse/WEB-2"),
		);
	});

	test("a search with no matches says so", async () => {
		serve({ "issues/search": () => [] });
		const { user } = await openBoard();
		await user.type(headerSearch(), "nothing here");

		expect(
			await screen.findByText("No work items match “nothing here”."),
		).toBeTruthy();
	});

	test("a failed search says so", async () => {
		serve({
			"issues/search": () => new RpcError(500, "INTERNAL_SERVER_ERROR"),
		});
		const { user } = await openBoard();
		await user.type(headerSearch(), "login");

		expect(await screen.findByText("Search failed. Try again.")).toBeTruthy();
	});

	test("a refused filter shows the server's reason", async () => {
		serve({
			"issues/search": () =>
				new RpcError(
					400,
					"BAD_REQUEST",
					"No project here has a label named “nope”.",
				),
		});
		const { user } = await openBoard();
		await user.type(headerSearch(), "label:nope");

		expect(
			await screen.findByText("No project here has a label named “nope”."),
		).toBeTruthy();
	});

	test("suggests filters, and choosing one completes the word", async () => {
		serve({ "issues/search": () => [] });
		const { user } = await openBoard();
		await user.type(headerSearch(), "crash is:o");

		await user.click(await screen.findByRole("option", { name: "is:overdue" }));
		await waitFor(() =>
			expect((headerSearch() as HTMLInputElement).value).toBe(
				"crash is:overdue ",
			),
		);
		expect(headerSearch().getAttribute("aria-expanded")).toBe("true");
	});

	test("one character asks for more instead of searching", async () => {
		serve({ "issues/search": () => [] });
		const { user } = await openBoard();
		await user.type(headerSearch(), "x");

		expect(
			await screen.findByText(
				"Type at least two characters, an ID like WEB-12, or a filter like assignee:me.",
			),
		).toBeTruthy();
		expect(api.inputsTo("issues/search")).toEqual([]);
	});
});
