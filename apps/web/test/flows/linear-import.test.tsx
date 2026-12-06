import { afterEach, describe, expect, test } from "bun:test";
import { type RpcHandler, renderApp } from "#/test/app";
import { cleanup, screen, within } from "#/test/dom";
import { me, workspaceApi } from "./workspace-api";

let api: ReturnType<typeof workspaceApi>;

afterEach(() => {
	cleanup();
	api.restore();
});

const csv =
	"ID,Team,Title,Status,Cycle Number\nENG-1,Engineering,Fix login,Todo,4\n";

const dryRun = {
	projects: [
		{
			sourceKey: "ENG",
			sourceName: "Engineering",
			include: true,
			id: "ENG",
			name: "Engineering",
			access: "private",
			idProblem: null,
			alreadyImported: false,
			states: ["Todo"],
			workItems: 1,
			subItems: 0,
			comments: 0,
			relations: 0,
			webLinks: 0,
			labels: 0,
			members: 1,
			cycles: 1,
			modules: 0,
		},
	],
	statuses: [{ name: "Todo", category: null, count: 1, target: "todo" }],
	users: [],
	sprints: [
		{
			name: "Cycle 4",
			items: 1,
			startDate: "2026-01-05",
			endDate: "2026-01-18",
		},
	],
	releases: [],
	customFields: [],
	candidates: [{ id: me.id, displayName: me.displayName, email: me.email }],
	totals: {
		projects: 1,
		workItems: 1,
		subItems: 0,
		comments: 0,
		relations: 0,
		cycles: 1,
		modules: 0,
	},
	warnings: [],
	errors: [],
};

const serve = (overrides: Record<string, RpcHandler>) => {
	api = workspaceApi(
		{ items: [] },
		{
			"workspaceMembers/find": () => [{ userId: me.id, role: "admin" }],
			...overrides,
		},
	);
};

describe("Linear import", () => {
	test("an admin uploads a Linear CSV, keeps its cycle dates and imports", async () => {
		serve({
			"linearImport/preview": () => dryRun,
			"linearImport/apply": () => ({
				projects: [{ id: "ENG", name: "Engineering", workItems: 1 }],
				totals: dryRun.totals,
				warnings: [],
			}),
		});
		const { user } = await renderApp("/team/settings/workspace/import");
		await screen.findByRole("heading", { name: "Import from Linear" });
		await user.upload(
			screen.getByLabelText("Linear CSV file"),
			new File([csv], "linear.csv", { type: "text/csv" }),
		);
		await screen.findByRole("heading", { name: "Review the import" });

		// No mapping on the first read, so the export's cycle dates are used.
		expect(api.inputsTo("linearImport/preview")).toEqual([
			{ workspaceId: "team", csv },
		]);
		expect(screen.getByText("Linear cycles to cycles")).toBeTruthy();
		expect(
			(screen.getByLabelText("Start of Cycle 4") as HTMLInputElement).value,
		).toBe("2026-01-05");

		await user.click(
			screen.getByRole("button", { name: "Import 1 work items" }),
		);
		const dialog = await screen.findByRole("alertdialog", {
			name: "Import into this workspace?",
		});
		await user.click(within(dialog).getByRole("button", { name: "Import" }));

		await screen.findByText("Import finished");
		expect(api.inputsTo("linearImport/apply")).toEqual([
			{
				workspaceId: "team",
				csv,
				mapping: {
					projects: {
						ENG: {
							include: true,
							id: "ENG",
							name: "Engineering",
							access: "private",
						},
					},
					statuses: {},
					users: {},
					customFields: {},
					sprints: {
						"Cycle 4": { startDate: "2026-01-05", endDate: "2026-01-18" },
					},
				},
			},
		]);
		expect(api.inputsTo("jiraImport/preview")).toEqual([]);
	});
});
