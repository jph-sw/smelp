import { afterEach, describe, expect, test } from "bun:test";
import { renderApp } from "#/test/app";
import { cleanup, screen, waitFor, within } from "#/test/dom";
import { workspaceApi } from "./workspace-api";

let api: ReturnType<typeof workspaceApi>;

afterEach(() => {
	cleanup();
	api.restore();
});

const gadget = (
	id: string,
	type: string,
	title: string,
	config: Record<string, unknown>,
	position: number,
) => ({
	id,
	dashboardId: "d-7",
	type,
	title,
	config,
	position,
	width: 2,
	height: 2,
	createdAt: 0,
	updatedAt: 0,
});

const GADGETS = [
	gadget("g-1", "createdCompleted", "Flow", { projectId: "WEB", days: 30 }, 0),
	gadget("g-2", "cycle", "Sprint", { projectId: "WEB", cycleId: "current" }, 1),
	gadget("g-3", "cycle", "Secret", { projectId: "SEC", cycleId: "current" }, 2),
	gadget("g-4", "myWork", "Mine", { limit: 10 }, 3),
	gadget("g-5", "activity", "Recent", { projectIds: [], limit: 10 }, 4),
];

const cycle = {
	id: "c-1",
	projectId: "WEB",
	name: "Sprint 9",
	goal: null,
	startDate: "2026-11-16",
	endDate: "2026-11-27",
	createdAt: 0,
	updatedAt: 0,
	status: "current",
	progress: {
		total: 2,
		backlog: 0,
		unstarted: 1,
		started: 0,
		completed: 1,
		cancelled: 0,
		points: { total: 6, completed: 3 },
	},
	velocity: null,
};

const RESULTS: Record<string, unknown> = {
	"g-1": {
		type: "createdCompleted",
		data: {
			available: true,
			project: { id: "WEB", name: "Web" },
			bucket: "day",
			points: [
				{ start: "2026-11-18", created: 2, completed: 0 },
				{ start: "2026-11-19", created: 1, completed: 3 },
			],
			totals: { created: 3, completed: 3 },
		},
	},
	"g-2": {
		type: "cycle",
		data: {
			available: true,
			project: { id: "WEB", name: "Web" },
			cycle,
			burnup: {
				unit: "points",
				days: [
					{ day: "2026-11-16", scope: 6, completed: 0 },
					{ day: "2026-11-17", scope: 6, completed: 3 },
				],
			},
		},
	},
	"g-3": {
		type: "cycle",
		data: {
			available: false,
			message:
				"This project isn't available to you. It may be private or gone.",
		},
	},
	"g-4": {
		type: "myWork",
		data: {
			items: [
				{
					id: "WEB-4",
					title: "Fix the login form",
					projectId: "WEB",
					projectName: "Web",
					stateName: "Todo",
					stateColor: "#888888",
					dueDate: null,
				},
			],
			more: false,
		},
	},
	"g-5": {
		type: "activity",
		data: {
			available: true,
			events: [
				{
					id: "e-1",
					type: "issue.created",
					createdAt: Date.parse("2026-11-19T10:00:00Z"),
					actorId: "u-2",
					actorName: "Robin",
					actorImage: null,
					project: { id: "WEB", name: "Web", exists: true },
					issue: { id: "WEB-5", title: "Write the docs", exists: true },
					details: {},
				},
			],
			more: false,
			hidden: 0,
		},
	},
};

function serve(extra: Parameters<typeof workspaceApi>[1] = {}) {
	api = workspaceApi(
		{ items: [] },
		{
			"dashboards/get": () => ({
				id: "d-7",
				workspaceId: "team",
				userId: "me",
				name: "Pulse",
				shared: 0,
				createdAt: 0,
				updatedAt: 0,
				canEdit: true,
				gadgets: GADGETS,
			}),
			"dashboards/gadgets/run": (input) =>
				RESULTS[(input as { id: string }).id],
			...extra,
		},
	);
}

describe("trend gadgets", () => {
	test("each gadget draws its data, and a hidden project says so", async () => {
		serve();
		await renderApp("/team/dashboards/d-7");
		const flow = await screen.findByRole("listitem", { name: "Flow" });
		// Once for screen readers, once as the hover title.
		expect(
			await within(flow).findAllByText(/Day of .*: 1 created, 3 completed/),
		).toHaveLength(2);
		expect(
			within(flow).getByRole("link", { name: "Web insights" }),
		).toBeTruthy();

		const sprint = screen.getByRole("listitem", { name: "Sprint" });
		await within(sprint).findByRole("link", { name: "Sprint 9" });
		expect(
			within(sprint).getByRole("img", { name: /Burn-up: 3 of 6 points done/ }),
		).toBeTruthy();

		const secret = screen.getByRole("listitem", { name: "Secret" });
		await within(secret).findByText(
			"This project isn't available to you. It may be private or gone.",
		);

		const mine = screen.getByRole("listitem", { name: "Mine" });
		await within(mine).findByText("Fix the login form");

		const recent = screen.getByRole("listitem", { name: "Recent" });
		await within(recent).findByText("Robin");
	});

	test("adds a Created vs completed gadget for a project", async () => {
		serve({
			"dashboards/gadgets/add": (input) => ({
				...gadget("g-9", "createdCompleted", "Created vs completed", {}, 5),
				...(input as object),
			}),
		});
		const { user } = await renderApp("/team/dashboards/d-7?edit=true");
		await screen.findByRole("heading", { name: "Pulse" });
		await user.click(screen.getByRole("button", { name: "Add gadget" }));
		const dialog = await screen.findByRole("dialog");
		await user.click(within(dialog).getByRole("combobox", { name: "Type" }));
		await user.click(
			await screen.findByRole("option", { name: "Created vs completed" }),
		);
		await user.click(within(dialog).getByRole("combobox", { name: "Project" }));
		await user.click(await screen.findByRole("option", { name: "Web" }));
		await user.click(within(dialog).getByRole("combobox", { name: "Period" }));
		await user.click(
			await screen.findByRole("option", { name: "Last 90 days, per week" }),
		);
		await user.click(
			within(dialog).getByRole("button", { name: "Add gadget" }),
		);
		await waitFor(() =>
			expect(api.inputsTo("dashboards/gadgets/add")).toEqual([
				{
					dashboardId: "d-7",
					type: "createdCompleted",
					title: "Created vs completed",
					config: { projectId: "WEB", days: 90 },
				},
			]),
		);
	});
});
