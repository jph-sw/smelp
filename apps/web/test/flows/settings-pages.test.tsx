import { afterEach, describe, expect, test } from "bun:test";
import { type RpcHandler, renderApp } from "#/test/app";
import { cleanup, screen, waitFor, within } from "#/test/dom";
import { me, workspaceApi } from "./workspace-api";

let api: ReturnType<typeof workspaceApi>;

afterEach(() => {
	cleanup();
	api.restore();
});

const workspace = (fields: Record<string, unknown> = {}) => ({
	id: "team",
	name: "Team",
	public: 0,
	viewerAccess: "member",
	...fields,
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
	intake: 0,
	anonymousIntake: 0,
	background: null,
	...fields,
});

const serve = (
	{ workspaceRole = "admin", projectRole = "admin" } = {},
	overrides: Record<string, RpcHandler> = {},
) => {
	api = workspaceApi(
		{ items: [] },
		{
			"workspace/find": () => workspace(),
			"workspaceMembers/find": () => [{ userId: me.id, role: workspaceRole }],
			"instance/status": () => ({ publicAccess: true }),
			"project/find": () => project(),
			"projectMembers/find": () => [
				{
					userId: me.id,
					role: projectRole,
					displayName: me.displayName,
					fullName: me.fullName,
					email: me.email,
				},
			],
			...overrides,
		},
	);
};

describe("workspace settings", () => {
	test("an admin renames the workspace", async () => {
		serve({}, { "workspace/update": () => workspace({ name: "Core" }) });
		const { user } = await renderApp("/team/settings/workspace");
		const name = await screen.findByRole("textbox", { name: "Workspace name" });
		await user.clear(name);
		await user.type(name, "Core");
		await user.click(screen.getByRole("button", { name: "Update workspace" }));

		await waitFor(() =>
			expect(api.inputsTo("workspace/update")).toEqual([
				{ workspaceId: "team", name: "Core" },
			]),
		);
		expect(await screen.findByText("Workspace updated.")).toBeTruthy();
	});

	test("a name that's too short isn't sent", async () => {
		serve();
		const { user } = await renderApp("/team/settings/workspace");
		const name = await screen.findByRole("textbox", { name: "Workspace name" });
		await user.clear(name);
		await user.type(name, "C");
		await user.click(screen.getByRole("button", { name: "Update workspace" }));

		expect(await screen.findByText("Use at least 2 characters.")).toBeTruthy();
		expect(api.inputsTo("workspace/update")).toEqual([]);
	});

	test("an admin makes the workspace public", async () => {
		serve({}, { "workspace/update": () => workspace({ public: 1 }) });
		const { user } = await renderApp("/team/settings/workspace");
		await user.click(
			await screen.findByRole("switch", { name: "Public workspace" }),
		);

		await waitFor(() =>
			expect(api.inputsTo("workspace/update")).toEqual([
				{ workspaceId: "team", public: true },
			]),
		);
	});

	test("deleting the workspace asks first, then deletes it", async () => {
		let deleted = false;
		serve(
			{},
			{
				"workspace/delete": () => {
					deleted = true;
					return null;
				},
				"workspaces/find": () =>
					deleted ? [] : [{ id: "team", name: "Team" }],
			},
		);
		const { user, router } = await renderApp("/team/settings/workspace");
		await user.click(await screen.findByRole("button", { name: "Delete" }));
		const dialog = await screen.findByRole("alertdialog", {
			name: 'Delete "Team"?',
		});
		expect(api.inputsTo("workspace/delete")).toEqual([]);
		await user.click(
			within(dialog).getByRole("button", { name: "Delete workspace" }),
		);

		await waitFor(() =>
			expect(api.inputsTo("workspace/delete")).toEqual([
				{ workspaceId: "team" },
			]),
		);
		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/create-workspace"),
		);
	});

	test("a member who isn't an admin can't change them", async () => {
		serve({ workspaceRole: "member" });
		await renderApp("/team/settings/workspace");
		expect(
			await screen.findByText(
				"Only workspace admins can change these settings.",
			),
		).toBeTruthy();
		expect(screen.queryByRole("textbox", { name: "Workspace name" })).toBe(
			null,
		);
	});
});

describe("project settings", () => {
	test("a project admin renames the project and makes it private", async () => {
		serve({}, { "project/update": () => project({ name: "Website" }) });
		const { user } = await renderApp("/team/settings/projects/WEB");
		const name = await screen.findByRole("textbox", { name: "Project name" });
		await user.clear(name);
		await user.type(name, "Website");
		await user.click(screen.getByRole("combobox", { name: "Access" }));
		await user.click(await screen.findByRole("option", { name: "Private" }));
		await user.click(screen.getByRole("button", { name: "Save changes" }));

		await waitFor(() =>
			expect(api.inputsTo("project/update")).toEqual([
				{
					projectId: "WEB",
					name: "Website",
					description: "",
					access: "private",
					icon: null,
				},
			]),
		);
		expect(await screen.findByText("Project updated.")).toBeTruthy();
	});

	test("archiving asks first, then archives the project", async () => {
		serve({}, { "project/archive": () => null });
		const { user } = await renderApp("/team/settings/projects/WEB");
		await user.click(await screen.findByRole("button", { name: "Archive" }));
		const dialog = await screen.findByRole("alertdialog", {
			name: 'Archive "Web"?',
		});
		await user.click(
			within(dialog).getByRole("button", { name: "Archive project" }),
		);

		await waitFor(() =>
			expect(api.inputsTo("project/archive")).toEqual([{ projectId: "WEB" }]),
		);
		expect(await screen.findByText("Project archived.")).toBeTruthy();
	});

	test("an archived project's details can't be edited", async () => {
		serve({}, { "project/find": () => project({ archivedAt: 1 }) });
		await renderApp("/team/settings/projects/WEB");
		const name = await screen.findByRole("textbox", { name: "Project name" });
		expect(name.closest("fieldset")?.disabled).toBe(true);
		expect(screen.getByRole("button", { name: "Unarchive" })).toBeTruthy();
	});

	test("a project member who isn't an admin can't change them", async () => {
		serve({ projectRole: "member", workspaceRole: "member" });
		await renderApp("/team/settings/projects/WEB");
		expect(
			await screen.findByText("Only project admins can change these settings."),
		).toBeTruthy();
	});
});

describe("account notifications", () => {
	test("email for one kind of notification turns on by itself", async () => {
		const off = { inbox: true, email: false, push: false };
		serve(
			{},
			{
				"auth/linkedAccounts": () => ({
					providers: [],
					linkable: [],
					hasPassword: true,
				}),
				"apiTokens/find": () => [],
				"auth/notificationPreferences": () => ({
					mention: off,
					assigned: off,
					reply: off,
					comment: off,
					status_changed: off,
					due_soon: off,
					intake_report: off,
					automation: off,
				}),
				"auth/updateNotificationPreferences": () => ({
					mention: { inbox: true, email: true, push: false },
					assigned: off,
					reply: off,
					comment: off,
					status_changed: off,
					due_soon: off,
					intake_report: off,
					automation: off,
				}),
			},
		);
		const { user } = await renderApp("/account");
		const mentionEmail = await screen.findByRole("switch", {
			name: "Mentions by email",
		});
		await waitFor(() =>
			expect(mentionEmail.getAttribute("aria-disabled")).not.toBe("true"),
		);
		expect(mentionEmail.getAttribute("aria-checked")).toBe("false");
		expect(
			screen
				.getByRole("switch", {
					name: "State changes on items you watch in the inbox",
				})
				.getAttribute("aria-checked"),
		).toBe("true");

		await user.click(mentionEmail);
		await waitFor(() =>
			expect(api.inputsTo("auth/updateNotificationPreferences")).toEqual([
				{ mention: { email: true } },
			]),
		);
		await waitFor(() =>
			expect(mentionEmail.getAttribute("aria-checked")).toBe("true"),
		);
		expect(
			screen
				.getByRole("switch", {
					name: "State changes on items you watch by email",
				})
				.getAttribute("aria-checked"),
		).toBe("false");
		expect(
			screen
				.getByRole("switch", { name: "Mentions by push" })
				.getAttribute("aria-checked"),
		).toBe("false");
	});

	test("says push needs HTTPS where the browser can't do it", async () => {
		const on = { inbox: true, email: false, push: true };
		serve(
			{},
			{
				"auth/linkedAccounts": () => ({
					providers: [],
					linkable: [],
					hasPassword: true,
				}),
				"apiTokens/find": () => [],
				"auth/notificationPreferences": () => ({
					mention: on,
					assigned: on,
					comment: on,
					status_changed: on,
					due_soon: on,
				}),
			},
		);
		await renderApp("/account");
		expect(
			await screen.findByText(
				"Push notifications need this site on HTTPS and a browser that supports them.",
			),
		).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Turn on push" })).toBeNull();
	});
});

describe("account email delivery", () => {
	test("switching to a daily digest shows when it goes out", async () => {
		const immediately = {
			frequency: "immediately",
			hour: 9,
			weekday: 1,
			timeZone: null,
			mentionsImmediate: true,
		};
		const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		serve(
			{},
			{
				"auth/linkedAccounts": () => ({
					providers: [],
					linkable: [],
					hasPassword: true,
				}),
				"apiTokens/find": () => [],
				"auth/emailDigest": () => immediately,
				"auth/updateEmailDigest": (input) => input,
			},
		);
		const { user } = await renderApp("/account");
		const delivery = await screen.findByRole("combobox", {
			name: "Send notification emails",
		});
		await waitFor(() =>
			expect(delivery.getAttribute("aria-disabled")).not.toBe("true"),
		);
		expect(screen.queryByRole("combobox", { name: "Time" })).toBe(null);

		await user.click(delivery);
		await user.click(
			await screen.findByRole("option", { name: "Daily digest" }),
		);
		await waitFor(() =>
			expect(api.inputsTo("auth/updateEmailDigest")).toEqual([
				{ ...immediately, frequency: "daily", timeZone },
			]),
		);
		expect(await screen.findByRole("combobox", { name: "Time" })).toBeTruthy();
		expect(screen.queryByRole("combobox", { name: "Day" })).toBe(null);
		expect(
			screen
				.getByRole("switch", { name: "Send mentions right away" })
				.getAttribute("aria-checked"),
		).toBe("true");
		expect(
			screen.getByText(new RegExp(`Times are in ${timeZone}`)),
		).toBeTruthy();
	});
});

describe("account single sign-on", () => {
	test("lists each linked provider, offers the rest, and unlinks the one pressed", async () => {
		serve(
			{},
			{
				"auth/linkedAccounts": () => ({
					providers: [
						{ id: "link-1", label: "Authentik" },
						{ id: "link-2", label: "GitLab" },
					],
					linkable: [{ id: "google", name: "Google" }],
					hasPassword: false,
				}),
				"auth/unlinkOidc": () => ({ success: true }),
				"apiTokens/find": () => [],
			},
		);
		const { user } = await renderApp("/account");
		expect(await screen.findByText("Linked to Authentik")).toBeTruthy();
		expect(screen.getByText("Linked to GitLab")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Link Google" })).toBeTruthy();

		// Without a password, the other provider is what keeps the account reachable.
		const unlinks = screen.getAllByRole("button", { name: "Unlink" });
		expect(unlinks).toHaveLength(2);
		await user.click(unlinks[1] as HTMLElement);
		await waitFor(() =>
			expect(api.inputsTo("auth/unlinkOidc")).toEqual([{ id: "link-2" }]),
		);
	});
});
