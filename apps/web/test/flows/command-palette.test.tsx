import { afterEach, describe, expect, test } from "bun:test";
import { type RpcHandler, renderApp } from "#/test/app";
import { cleanup, screen, waitFor, within } from "#/test/dom";
import { workItem, workspaceApi } from "./workspace-api";

let api: ReturnType<typeof workspaceApi>;

afterEach(() => {
	cleanup();
	api.restore();
});

const cycle = (id: string, name: string, startDate: string) => ({
	id,
	projectId: "WEB",
	name,
	startDate,
	endDate: startDate.replace(/-01$/, "-14"),
	status: "upcoming",
});

const items = [workItem("WEB-1", { title: "Fix login" })];

async function openBoard(overrides: Record<string, RpcHandler> = {}) {
	api = workspaceApi(
		{ items },
		{
			"cycles/find": () => [
				cycle("c3", "Sprint 3", "2026-11-01"),
				cycle("c4", "Sprint 4", "2026-12-01"),
			],
			"modules/find": () => [{ id: "m1", projectId: "WEB", name: "Billing" }],
			"issues/search": () => [
				{
					id: "WEB-1",
					title: "Fix login",
					stateName: "Todo",
					stateColor: "#888888",
					projectName: "Web",
					projectArchived: false,
					assigneeName: null,
					assigneeImage: null,
				},
			],
			...overrides,
		},
	);
	const app = await renderApp("/team/projects/WEB");
	await screen.findByRole("searchbox", { name: "Search work items" });
	return app;
}

const palette = () => screen.getByRole("dialog", { name: "Command palette" });
const paletteInput = () =>
	within(palette()).getByRole("combobox", {
		name: "Search pages, work items and actions",
	});

describe("command palette", () => {
	test("Ctrl+K, a cycle's name and Enter open that cycle", async () => {
		const { user, router } = await openBoard();
		await user.keyboard("{Control>}k{/Control}");
		await within(palette()).findByRole("option", { name: /Sprint 4/ });
		expect(document.activeElement).toBe(paletteInput());
		await user.keyboard("Sprint 4{Enter}");

		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/team/projects/WEB/cycles/c4",
			),
		);
		expect(
			screen.queryByRole("dialog", { name: "Command palette" }),
		).toBeNull();
	});

	test("opens from inside a text field and finds a module", async () => {
		const { user, router } = await openBoard();
		await user.click(
			screen.getByRole("searchbox", { name: "Search work items" }),
		);
		await user.keyboard("{Control>}k{/Control}");
		await within(palette()).findByRole("option", { name: /Billing/ });
		await user.type(paletteInput(), "bill");
		await user.keyboard("{Enter}");

		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/team/projects/WEB/modules/m1",
			),
		);
	});

	test("searches work items through the API", async () => {
		const { user, router } = await openBoard();
		await user.keyboard("{Control>}k{/Control}");
		await user.type(paletteInput(), "login");
		await user.click(
			await within(palette()).findByRole("option", { name: /Fix login/ }),
		);

		expect(api.inputsTo("issues/search")).toContainEqual({
			workspaceId: "team",
			query: "login",
			today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
		});
		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/team/browse/WEB-1"),
		);
	});

	test("switches the theme", async () => {
		const { user } = await openBoard();
		await user.keyboard("{Control>}k{/Control}");
		await user.type(paletteInput(), "dark theme");
		await user.keyboard("{Enter}");

		await waitFor(() =>
			expect(document.documentElement.classList.contains("dark")).toBe(true),
		);
		await user.keyboard("{Control>}k{/Control}");
		await user.type(paletteInput(), "light theme");
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(document.documentElement.classList.contains("dark")).toBe(false),
		);
	});
});
