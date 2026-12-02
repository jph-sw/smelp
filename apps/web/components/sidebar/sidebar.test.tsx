import { afterEach, describe, expect, test } from "bun:test";
// ui-sdk's shared shortcuts stay inert when they load before the DOM exists.
import "#/test/dom";
import type { tables } from "@smelp/db";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { RichTextEditor } from "#/components/rich-text/rich-text-editor";
import { SidebarProvider } from "#/components/ui/sidebar";
import type { WorkspaceViewer } from "#/lib/workspace-viewer";
import { act, cleanup, render, screen, userEvent } from "#/test/dom";
import {
	closeCreateIssueDialog,
	useCreateIssueDialogStore,
} from "../issue/create-issue-dialog-store";
import { AppSidebar } from "./sidebar";

afterEach(cleanup);

const workspace = { id: "team", name: "Team" } as tables["workspace"];
type SidebarProject = tables["project"] & {
	isMember: boolean;
	isArchived: boolean;
	role: tables["auth_space_member"]["role"] | null;
};

const projects = [
	{ id: "WEB", name: "Web", isMember: true, isArchived: false, role: "member" },
] as SidebarProject[];

const guestProjects = [
	{ id: "WEB", name: "Web", isMember: true, isArchived: false, role: "guest" },
] as SidebarProject[];

function DialogState() {
	const { isOpen, params } = useCreateIssueDialogStore();
	// Named, because ui-sdk's screen reader announcer also has the status role
	// and can be in the body too.
	return (
		<output aria-label="Create dialog">
			{isOpen ? `Creating in ${params.projectName}` : ""}
		</output>
	);
}

const dialogState = () => screen.getByRole("status", { name: "Create dialog" });

async function renderSidebar(
	viewer: WorkspaceViewer,
	sidebarProjects = projects,
) {
	const root = createRootRoute();
	const group = createRoute({ getParentRoute: () => root, id: "(workspace)" });
	const workspaceRoute = createRoute({
		getParentRoute: () => group,
		path: "$id",
		beforeLoad: () => ({ viewer }),
		component: () => (
			<SidebarProvider>
				<AppSidebar workspace={workspace} projects={sidebarProjects} />
				<input aria-label="Title" />
				<textarea aria-label="Notes" />
				<RichTextEditor value="" aria-label="Description" />
				<DialogState />
			</SidebarProvider>
		),
	});
	const router = createRouter({
		routeTree: root.addChildren([group.addChildren([workspaceRoute])]),
		history: createMemoryHistory({ initialEntries: ["/team"] }),
	});
	await act(() => router.load());
	render(
		<QueryClientProvider client={new QueryClient()}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	await screen.findByText("Home");
	return userEvent.setup();
}

const member: WorkspaceViewer = {
	mode: "member",
	role: "member",
	user: { id: "user-1" } as Extract<
		WorkspaceViewer,
		{ mode: "member" }
	>["user"],
};

describe("AppSidebar create shortcut", () => {
	afterEach(() => act(() => closeCreateIssueDialog()));

	test("c opens the create dialog for the project", async () => {
		const user = await renderSidebar(member);
		await user.keyboard("c");
		expect(dialogState().textContent).toBe("Creating in Web");
	});

	test.each(["Title", "Notes", "Description"])(
		"c typed into %s stays text",
		async (field) => {
			const user = await renderSidebar(member);
			await user.type(screen.getByLabelText(field), "c");
			expect(dialogState().textContent).toBe("");
		},
	);

	test("public viewers get no shortcut", async () => {
		const user = await renderSidebar({ mode: "public", user: null });
		await user.keyboard("c");
		expect(dialogState().textContent).toBe("");
	});

	test("the button advertises the key", async () => {
		await renderSidebar(member);
		expect(
			screen
				.getByRole("button", { name: /New work item/ })
				.getAttribute("aria-keyshortcuts"),
		).toBe("C");
	});

	test("instance admins see non-member projects and can create items", async () => {
		const nonMemberProjects = [
			{
				id: "ADM",
				name: "Admin View",
				isMember: false,
				isArchived: false,
				role: null,
			},
		] as SidebarProject[];
		const user = await renderSidebar(
			{ mode: "instanceAdmin", user: member.user },
			nonMemberProjects,
		);
		expect(screen.getByRole("link", { name: "Admin View" })).toBeTruthy();
		await user.keyboard("c");
		expect(dialogState().textContent).toBe("Creating in Admin View");
	});

	test("project guests get no button and no shortcut", async () => {
		const user = await renderSidebar(member, guestProjects);
		expect(screen.queryByRole("button", { name: /New work item/ })).toBeNull();
		await user.keyboard("c");
		expect(dialogState().textContent).toBe("");
	});

	test("instance admins who are guests in a project can still create there", async () => {
		const user = await renderSidebar(
			{ mode: "instanceAdmin", user: member.user },
			guestProjects,
		);
		await user.keyboard("c");
		expect(dialogState().textContent).toBe("Creating in Web");
	});

	test("a guest in one project creates in a project they're a member of", async () => {
		const user = await renderSidebar(member, [
			...guestProjects,
			{
				id: "API",
				name: "Api",
				isMember: true,
				isArchived: false,
				role: "member",
			} as SidebarProject,
		]);
		await user.keyboard("c");
		expect(dialogState().textContent).toBe("Creating in Api");
	});
});
