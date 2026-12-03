import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { ProjectMember, tables } from "@smelp/db";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import type { Label } from "#/lib/data/label";
import { act, cleanup, render, screen, userEvent, waitFor } from "#/test/dom";
import { type IssueFieldChanges, IssueList } from "./issue-list";

afterEach(cleanup);

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
] as tables["state"][];

const members = [
	{ userId: "user-1", displayName: "Ada", fullName: "Ada" },
	{ userId: "user-2", displayName: "Grace", fullName: "Grace" },
] as ProjectMember[];

const issues = [
	{
		id: "WEB-1",
		projectId: "web",
		title: "Ship the list",
		type: "task",
		state: "todo",
		assignee: null,
		priority: "none",
		dueDate: null,
		rank: "a1",
		updatedAt: 0,
	},
	{
		id: "WEB-2",
		projectId: "web",
		title: "Polish the list",
		type: "task",
		state: "todo",
		assignee: "user-1",
		priority: "high",
		dueDate: "2026-12-24",
		rank: "a2",
		updatedAt: 0,
	},
] as tables["issue"][];

const labels = [
	{ id: "label-bug", projectId: "web", name: "Bug", color: "#ff0000" },
	{ id: "label-ui", projectId: "web", name: "UI", color: "#0000ff" },
] as Label[];

async function renderList(
	onFieldChange?: (issueId: string, changes: IssueFieldChanges) => void,
	projectLabels: Label[] = [],
) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { enabled: false, staleTime: Infinity } },
	});
	queryClient.setQueryData(["auth", "me"], { id: "user-1" });
	const root = createRootRoute({
		component: () => (
			<IssueList
				issues={issues}
				states={states}
				members={members}
				labels={projectLabels}
				workspaceId="team"
				onFieldChange={onFieldChange}
			/>
		),
	});
	const router = createRouter({
		routeTree: root,
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	await screen.findByText(issues[0].title);
	return { router, queryClient, user: userEvent.setup() };
}

describe("IssueList inline fields", () => {
	test("assigning a row from the list changes its assignee, and stays on the list", async () => {
		const onFieldChange = mock(
			(_issueId: string, _changes: IssueFieldChanges) => {},
		);
		const { router, user } = await renderList(onFieldChange);
		await user.click(
			screen.getByRole("combobox", { name: "Assignee of WEB-1: Unassigned" }),
		);
		await user.click(await screen.findByRole("option", { name: /Grace/ }));
		expect(onFieldChange.mock.calls).toEqual([
			["WEB-1", { assignee: "user-2" }],
		]);
		expect(router.state.location.pathname).toBe("/");
	});

	test("choosing a priority changes that row's priority", async () => {
		const onFieldChange = mock(
			(_issueId: string, _changes: IssueFieldChanges) => {},
		);
		const { router, user } = await renderList(onFieldChange);
		await user.click(
			screen.getByRole("combobox", { name: "Priority of WEB-2: High" }),
		);
		await user.click(screen.getByRole("option", { name: "Low" }));
		expect(onFieldChange.mock.calls).toEqual([["WEB-2", { priority: "low" }]]);
		expect(router.state.location.pathname).toBe("/");
	});

	test("the due date opens the sidebar's date field, and clearing it saves no date", async () => {
		const onFieldChange = mock(
			(_issueId: string, _changes: IssueFieldChanges) => {},
		);
		const { router, user } = await renderList(onFieldChange);
		await user.click(
			screen.getByRole("button", { name: /^Due date of WEB-2: / }),
		);
		const field = await screen.findByLabelText("Due date");
		expect((field as HTMLInputElement).value).toBe("2026-12-24");
		await user.click(field);
		expect(router.state.location.pathname).toBe("/");
		await user.click(screen.getByRole("button", { name: "Clear due date" }));
		expect(onFieldChange.mock.calls).toEqual([["WEB-2", { dueDate: null }]]);
		expect(router.state.location.pathname).toBe("/");
	});

	test("is read-only without onFieldChange", async () => {
		await renderList();
		expect(screen.queryByRole("combobox", { name: /^Assignee of/ })).toBeNull();
		expect(screen.queryByRole("combobox", { name: /^Priority of/ })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Due date of/ })).toBeNull();
		expect(screen.getByTitle("Assigned to Ada")).toBeTruthy();
	});
});

describe("IssueList field shortcuts", () => {
	const focusedRow = () =>
		document.activeElement
			?.closest("[data-row-id]")
			?.getAttribute("data-row-id");

	test("A assigns the focused row by keyboard, and focus goes back to the row", async () => {
		const onFieldChange = mock(
			(_issueId: string, _changes: IssueFieldChanges) => {},
		);
		const { user } = await renderList(onFieldChange);
		await user.keyboard("ja");
		await screen.findByRole("option", { name: /Grace/ });
		await user.keyboard("Grace{Enter}");
		expect(onFieldChange.mock.calls).toEqual([
			["WEB-1", { assignee: "user-2" }],
		]);
		await waitFor(() => expect(focusedRow()).toBe("WEB-1"));
		expect(document.activeElement?.tagName).toBe("A");
	});

	test("P changes the focused row's priority, and I assigns it to me", async () => {
		const onFieldChange = mock(
			(_issueId: string, _changes: IssueFieldChanges) => {},
		);
		const { user } = await renderList(onFieldChange);
		await user.keyboard("jjp");
		await screen.findByRole("option", { name: "Low" });
		await user.keyboard("{ArrowDown}{Enter}");
		await waitFor(() => expect(focusedRow()).toBe("WEB-2"));
		await user.keyboard("ki");
		expect(onFieldChange.mock.calls).toEqual([
			["WEB-2", { priority: "urgent" }],
			["WEB-1", { assignee: "user-1" }],
		]);
	});

	test("A, P and I do nothing without onFieldChange", async () => {
		const { user } = await renderList();
		await user.keyboard("japi");
		expect(screen.queryByRole("listbox")).toBeNull();
	});

	test("L opens the focused row's labels, and a label picked by keyboard is saved", async () => {
		const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () =>
			Response.json({ json: null })) as unknown as typeof fetch);
		try {
			const { queryClient, user } = await renderList(() => {}, labels);
			queryClient.setQueryData(["issues", "web"], issues);
			await user.keyboard("jjl");
			await screen.findByRole("option", { name: "UI" });
			await user.keyboard("UI{Enter}");
			await waitFor(() => expect(fetchSpy.mock.calls.length).toBe(1));
			const request = fetchSpy.mock.calls[0]?.[0] as Request;
			expect(request.url).toContain("issue/setLabels");
			expect((await request.json()).json).toEqual({
				id: "WEB-2",
				labelIds: ["label-ui"],
			});
			const cached = queryClient.getQueryData<
				(tables["issue"] & { labelIds?: string[] })[]
			>(["issues", "web"]);
			expect(cached?.find((issue) => issue.id === "WEB-2")?.labelIds).toEqual([
				"label-ui",
			]);
			await user.keyboard("{Escape}");
			await waitFor(() => expect(focusedRow()).toBe("WEB-2"));
			expect(document.activeElement?.tagName).toBe("A");
		} finally {
			fetchSpy.mockRestore();
		}
	});

	test("each row's labels open from the row", async () => {
		const { user } = await renderList(() => {}, labels);
		await user.click(
			screen.getByRole("combobox", { name: "Labels of WEB-1: No labels" }),
		);
		expect(await screen.findByRole("option", { name: "Bug" })).toBeTruthy();
	});

	test("L does nothing without onFieldChange or without labels", async () => {
		const { user } = await renderList(undefined, labels);
		expect(screen.queryByRole("combobox", { name: /^Labels of/ })).toBeNull();
		await user.keyboard("jl");
		expect(screen.queryByRole("listbox")).toBeNull();
		cleanup();
		const second = await renderList(() => {});
		expect(screen.queryByRole("combobox", { name: /^Labels of/ })).toBeNull();
		await second.user.keyboard("jl");
		expect(screen.queryByRole("listbox")).toBeNull();
	});
});
