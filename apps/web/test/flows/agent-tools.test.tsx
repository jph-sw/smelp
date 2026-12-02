import { afterEach, describe, expect, test } from "bun:test";
import { agentTools, createAgent } from "@ui-sdk/react/agent";
import { type RpcHandler, renderApp } from "#/test/app";
import { cleanup, screen, waitFor } from "#/test/dom";
import { me, workspaceApi } from "./workspace-api";

// One bridge for the file: it has no destroy, and it keeps components earlier
// tests removed as offPage, so every check below skips those.
const agent = createAgent();

let api: ReturnType<typeof workspaceApi> | undefined;

afterEach(() => {
	cleanup();
	api?.restore();
	api = undefined;
});

const project = (fields: Record<string, unknown> = {}) => ({
	id: "WEB",
	name: "Web",
	description: "",
	icon: null,
	access: "public",
	archivedAt: null,
	workspaceId: "team",
	boardOpensOnCurrentCycle: 0,
	background: null,
	...fields,
});

const serve = (overrides: Record<string, RpcHandler> = {}) => {
	api = workspaceApi(
		{ items: [] },
		{
			"workspace/find": () => ({
				id: "team",
				name: "Team",
				public: 0,
				viewerAccess: "member",
			}),
			"workspaceMembers/find": () => [{ userId: me.id, role: "admin" }],
			"instance/status": () => ({ publicAccess: true }),
			"project/find": () => project(),
			"projectMembers/find": () => [
				{
					userId: me.id,
					role: "admin",
					displayName: me.displayName,
					fullName: me.fullName,
					email: me.email,
				},
			],
			...overrides,
		},
	);
};

const onPage = () =>
	agent
		.snapshot()
		.filter((entry) => !entry.offPage && entry.component !== "more");

// The empty toast region and the account menu's avatar have no name yet
// (SMELP-193), so the name check leaves them to the failing test at the end.
const unnamedShell = new Set(["toast", "avatar"]);
const appControls = () =>
	onPage().filter((entry) => !unnamedShell.has(entry.component));

function expectNamed(labels: string[]) {
	const components = appControls();
	for (const entry of components) {
		expect(
			entry.label,
			`${entry.component} ${entry.ref} has no name`,
		).toBeTruthy();
	}
	const seen = components.map((entry) => entry.label);
	for (const label of labels) {
		expect(seen, `${label} is missing from the snapshot`).toContain(label);
	}
}

describe("agent tools", () => {
	test("the bridge offers snapshot, act and query with input schemas", () => {
		expect(agentTools.map((tool) => tool.name).sort()).toEqual([
			"act",
			"query",
			"snapshot",
		]);
		for (const tool of agentTools) {
			expect(tool.description, `${tool.name} has no description`).toBeTruthy();
			expect(tool.inputSchema.type).toBe("object");
		}
		const act = agentTools.find((tool) => tool.name === "act");
		expect(act?.inputSchema.required).toEqual(["steps"]);
	});

	test("an agent renames a project and makes it private", async () => {
		serve({ "project/update": () => project({ name: "Website" }) });
		await renderApp("/team/settings/projects/WEB");
		await screen.findByRole("textbox", { name: "Project name" });
		expectNamed([
			"Project name",
			"Description",
			"Access",
			"Open the board on the current cycle",
		]);

		const result = await agent.act({
			steps: [
				{ ref: "Project name", action: "setValue", args: ["Website"] },
				{ ref: "Access", action: "setValue", args: ["Private"] },
				{ ref: "Save changes", action: "press" },
			],
		});
		expect(result.ok, result.error?.message).toBe(true);
		await waitFor(() =>
			expect(api?.inputsTo("project/update")).toEqual([
				{
					projectId: "WEB",
					name: "Website",
					description: "",
					access: "private",
					icon: null,
				},
			]),
		);
	});

	test("an agent renames the workspace and makes it public", async () => {
		serve({ "workspace/update": () => ({ id: "team", name: "Core" }) });
		await renderApp("/team/settings/workspace");
		await screen.findByRole("textbox", { name: "Workspace name" });
		expectNamed(["Workspace name", "Public workspace"]);

		const result = await agent.act({
			steps: [
				{ ref: "Workspace name", action: "setValue", args: ["Core"] },
				{ ref: "Update workspace", action: "press" },
				{ ref: "Public workspace", action: "setChecked", args: [true] },
			],
		});
		expect(result.ok, result.error?.message).toBe(true);
		await waitFor(() =>
			expect(api?.inputsTo("workspace/update")).toEqual(
				expect.arrayContaining([
					{ workspaceId: "team", name: "Core" },
					{ workspaceId: "team", public: true },
				]),
			),
		);
	});

	test("an agent maps a Jira user on the import review", async () => {
		const dryRun = {
			projects: [],
			statuses: [],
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
			candidates: [{ id: me.id, displayName: me.displayName, email: me.email }],
			totals: {
				projects: 0,
				workItems: 0,
				subItems: 0,
				comments: 0,
				relations: 0,
				cycles: 0,
			},
			warnings: [],
			errors: [],
		};
		serve({ "jiraImport/preview": () => dryRun });
		const { user } = await renderApp("/team/settings/workspace/import");
		const input = await waitFor(() => {
			const found =
				document.querySelector<HTMLInputElement>('input[type="file"]');
			if (!found) throw new Error("No file input yet");
			return found;
		});
		await user.upload(input, new File(["Summary\n"], "jira.csv"));
		await screen.findByRole("heading", { name: "Review the import" });
		expectNamed(["Person for Ada L.", "Check again"]);

		const result = await agent.act({
			steps: [
				{
					ref: "Person for Ada L.",
					action: "setValue",
					args: [`${me.displayName} (${me.email})`],
				},
				{ ref: "Check again", action: "press" },
			],
		});
		expect(result.ok, result.error?.message).toBe(true);
		await waitFor(() =>
			expect(api?.inputsTo("jiraImport/preview").at(-1)).toMatchObject({
				mapping: { users: { ada: me.id } },
			}),
		);
	});

	test.failing("every component an agent sees has a name (SMELP-193)", async () => {
		serve();
		await renderApp("/team/settings/workspace");
		await screen.findByRole("textbox", { name: "Workspace name" });
		expect(onPage().filter((entry) => !entry.label)).toEqual([]);
	});
});
