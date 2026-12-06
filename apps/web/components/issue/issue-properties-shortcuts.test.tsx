import { afterEach, describe, expect, mock, test } from "bun:test";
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
import { IssueProperties } from "./issue-properties";

afterEach(cleanup);

const states = [
	{ id: "todo", name: "Todo", color: "#000000", group: "unstarted" },
	{ id: "done", name: "Done", color: "#00aa00", group: "completed" },
] as tables["state"][];

const members = [
	{ userId: "user-1", displayName: "Ada", fullName: "Ada" },
	{ userId: "user-2", displayName: "Grace", fullName: "Grace" },
] as ProjectMember[];

const labels = [
	{ id: "bug", name: "Bug", color: "#ff0000" },
	{ id: "ui", name: "UI", color: "#0000ff" },
] as Label[];

const issue = {
	id: "WEB-1",
	projectId: "web",
	title: "Ship it",
	type: "task",
	state: "todo",
	assignee: null,
	priority: "none",
	parentId: null,
	moduleId: null,
	cycleId: null,
	dueDate: null,
	estimate: null,
	labelIds: [],
	customFields: {},
	fixReleaseIds: [],
	affectsReleaseIds: [],
	createdByName: null,
	updatedByName: null,
	createdAt: 0,
	updatedAt: 0,
} as unknown as Parameters<typeof IssueProperties>[0]["issue"];

type Changes = Parameters<Parameters<typeof IssueProperties>[0]["onUpdate"]>[0];

async function renderProperties({ canWrite = true } = {}) {
	const onUpdate = mock((_: Changes) => {});
	const queryClient = new QueryClient({
		defaultOptions: { queries: { enabled: false, staleTime: Infinity } },
	});
	queryClient.setQueryData(["auth", "me"], { id: "user-2" });
	queryClient.setQueryData(["github-refs", issue.id], []);
	const root = createRootRoute({
		component: () => (
			<IssueProperties
				issue={issue}
				workspaceId="team"
				states={states}
				members={members}
				canWrite={canWrite}
				canManage={false}
				parentOptions={[]}
				modules={[]}
				cycles={[]}
				labels={labels}
				releases={[]}
				customFields={[]}
				onUpdate={onUpdate}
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
	await screen.findByLabelText("Due date");
	return { onUpdate, user: userEvent.setup() };
}

describe("IssueProperties shortcuts", () => {
	test("A opens the assignee picker and a member picked by keyboard is assigned", async () => {
		const { onUpdate, user } = await renderProperties();
		await user.keyboard("a");
		await screen.findByRole("option", { name: /Ada/ });
		await user.keyboard("Ada");
		await user.keyboard("{Enter}");
		expect(onUpdate.mock.calls).toEqual([[{ assignee: "user-1" }]]);
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
		expect(document.activeElement?.getAttribute("role")).not.toBe("combobox");
	});

	test("I assigns the item to the signed-in user", async () => {
		const { onUpdate, user } = await renderProperties();
		await user.keyboard("i");
		expect(onUpdate.mock.calls).toEqual([[{ assignee: "user-2" }]]);
	});

	test("S and P open the state and priority pickers", async () => {
		const { onUpdate, user } = await renderProperties();
		await user.keyboard("s");
		await screen.findByRole("option", { name: "Done" });
		await user.keyboard("{ArrowDown}{Enter}");
		expect(onUpdate.mock.calls).toEqual([[{ state: "done" }]]);
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
		await user.keyboard("p");
		await screen.findByRole("option", { name: "Urgent" });
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	});

	test("L opens the labels picker", async () => {
		const { user } = await renderProperties();
		await user.keyboard("l");
		expect(await screen.findByRole("option", { name: "Bug" })).toBeDefined();
	});

	test("nothing fires while typing, or without write access", async () => {
		const { onUpdate, user } = await renderProperties();
		const input = document.createElement("input");
		document.body.append(input);
		input.focus();
		await user.keyboard("asipl");
		expect(input.value).toBe("asipl");
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(onUpdate).not.toHaveBeenCalled();
		input.remove();
		cleanup();

		const readOnly = await renderProperties({ canWrite: false });
		await readOnly.user.keyboard("ai");
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(readOnly.onUpdate).not.toHaveBeenCalled();
	});
});
