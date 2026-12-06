import { afterEach, describe, expect, test } from "bun:test";
import { type RpcHandler, renderApp } from "#/test/app";
import { cleanup, screen, waitFor, within } from "#/test/dom";
import { me, workspaceApi } from "./workspace-api";

let api: ReturnType<typeof workspaceApi>;

afterEach(() => {
	cleanup();
	api.restore();
});

const csv = "Summary,Issue key,Status\nFix login,OPS-1,Open\n";

const dryRun = (overrides: Record<string, unknown> = {}) => ({
	projects: [
		{
			sourceKey: "OPS",
			sourceName: "Operations",
			include: true,
			id: "OPS",
			name: "Operations",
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
			cycles: 0,
			modules: 0,
		},
	],
	statuses: [{ name: "Open", category: "To Do", count: 1, target: "todo" }],
	users: [
		{
			key: "ada",
			name: "Ada L.",
			assigned: 1,
			comments: 0,
			userId: null,
			matchedBy: null,
		},
	],
	sprints: [],
	releases: [],
	customFields: [],
	candidates: [{ id: me.id, displayName: me.displayName, email: me.email }],
	totals: {
		projects: 1,
		workItems: 1,
		subItems: 0,
		comments: 0,
		relations: 0,
		cycles: 0,
		modules: 0,
	},
	warnings: [],
	errors: [],
	...overrides,
});

const serve = (role: string, overrides: Record<string, RpcHandler> = {}) => {
	api = workspaceApi(
		{ items: [] },
		{
			"workspaceMembers/find": () => [{ userId: me.id, role }],
			...overrides,
		},
	);
};

async function openImport() {
	const app = await renderApp("/team/settings/workspace/import");
	await screen.findByRole("heading", { name: "Import from Jira" });
	return app;
}

async function upload(user: Awaited<ReturnType<typeof openImport>>["user"]) {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (!input) throw new Error("No file input on the import page");
	await user.upload(input, new File([csv], "jira.csv", { type: "text/csv" }));
	await screen.findByRole("heading", { name: "Review the import" });
}

describe("Jira import", () => {
	test("an admin uploads a CSV, maps a user, checks again and imports", async () => {
		serve("admin", {
			"jiraImport/preview": () => dryRun(),
			"jiraImport/apply": () => ({
				projects: [{ id: "OPS", name: "Operations", workItems: 1 }],
				totals: dryRun().totals,
				warnings: [],
			}),
		});
		const { user } = await openImport();
		await upload(user);

		expect(api.inputsTo("jiraImport/preview")).toEqual([
			{ workspaceId: "team", csv },
		]);
		expect(
			screen.getByText("jira.csv. Nothing has been saved yet."),
		).toBeTruthy();

		await user.click(
			screen.getByRole("combobox", { name: "Person for Ada L." }),
		);
		await user.click(
			await screen.findByRole("option", {
				name: `${me.displayName} (${me.email})`,
			}),
		);
		const importButton = screen.getByRole("button", {
			name: "Import 1 work items",
		});
		await waitFor(() =>
			expect(importButton.hasAttribute("disabled")).toBe(true),
		);
		expect(screen.getByText(/You changed something/)).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "Check again" }));
		await waitFor(() =>
			expect(importButton.hasAttribute("disabled")).toBe(false),
		);
		expect(api.inputsTo("jiraImport/preview").at(-1)).toMatchObject({
			mapping: { users: { ada: me.id }, statuses: {} },
		});

		await user.click(importButton);
		const dialog = await screen.findByRole("alertdialog", {
			name: "Import into this workspace?",
		});
		await user.click(within(dialog).getByRole("button", { name: "Import" }));

		await screen.findByText("Import finished");
		expect(api.inputsTo("jiraImport/apply")).toEqual([
			{
				workspaceId: "team",
				csv,
				mapping: {
					projects: {
						OPS: {
							include: true,
							id: "OPS",
							name: "Operations",
							access: "private",
						},
					},
					statuses: {},
					users: { ada: me.id },
					customFields: {},
					sprints: {},
				},
			},
		]);
		expect(screen.getByRole("link", { name: /Operations/ })).toBeTruthy();
	});

	test("an admin chooses how each custom field column comes in", async () => {
		const customer = {
			name: "Customer",
			items: 3,
			distinct: 2,
			repeated: false,
			samples: ["Acme", "Globex"],
			suggested: "select",
			choice: "select",
			skippedValues: 0,
		};
		serve("admin", {
			"jiraImport/preview": () => dryRun({ customFields: [customer] }),
		});
		const { user } = await openImport();
		await upload(user);

		expect(screen.getByText("Jira custom fields")).toBeTruthy();
		expect(screen.getByText(/3 item\(s\)\. Like Acme, Globex/)).toBeTruthy();
		const picker = screen.getByRole("combobox", {
			name: "Import Customer as",
		});
		expect(picker.textContent).toContain("Select (suggested)");

		await user.click(picker);
		await user.click(await screen.findByRole("option", { name: "Skip" }));
		await user.click(screen.getByRole("button", { name: "Check again" }));
		await waitFor(() =>
			expect(api.inputsTo("jiraImport/preview").at(-1)).toMatchObject({
				mapping: { customFields: { Customer: "skip" } },
			}),
		);
	});

	test("the review lists the releases made from versions", async () => {
		serve("admin", {
			"jiraImport/preview": () =>
				dryRun({ releases: [{ name: "2.4 beta", items: 3 }] }),
		});
		const { user } = await openImport();
		await upload(user);

		expect(screen.getByText("Jira versions to releases")).toBeTruthy();
		const row = screen.getByText("2.4 beta").closest("li") as HTMLElement;
		expect(within(row).getByText("3 item(s)")).toBeTruthy();
	});

	test("errors in the file keep the import button off", async () => {
		serve("admin", {
			"jiraImport/preview": () =>
				dryRun({ errors: ["Row 3 has no issue key."] }),
		});
		const { user } = await openImport();
		await upload(user);

		expect(screen.getByText("Fix these before importing")).toBeTruthy();
		expect(screen.getByText("Row 3 has no issue key.")).toBeTruthy();
		expect(
			screen
				.getByRole("button", { name: "Import 1 work items" })
				.hasAttribute("disabled"),
		).toBe(true);
	});

	test("Start over goes back to the upload step", async () => {
		serve("admin", { "jiraImport/preview": () => dryRun() });
		const { user } = await openImport();
		await upload(user);

		await user.click(screen.getByRole("button", { name: "Start over" }));
		expect(
			await screen.findByRole("button", { name: "Choose CSV file" }),
		).toBeTruthy();
	});

	test("a member who isn't an admin can't import", async () => {
		serve("member");
		await renderApp("/team/settings/workspace/import");
		expect(
			await screen.findByText("Only workspace admins can import data."),
		).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Choose CSV file" })).toBe(
			null,
		);
	});
});
