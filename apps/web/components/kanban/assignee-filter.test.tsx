import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ProjectMember } from "@smelp/db";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UNASSIGNED } from "#/lib/board-filters";
import { cleanup, render, screen, userEvent } from "#/test/dom";
import { AssigneeFilter } from "./assignee-filter";

const member = (userId: string, displayName: string, email: string) =>
	({ userId, displayName, fullName: displayName, email }) as ProjectMember;

const me = member("user-1", "Me", "me@example.test");
const alice = member("user-2", "Alice", "alice@example.test");

function renderAssigneeFilter(value: string[] | undefined) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { enabled: false, staleTime: Infinity } },
	});
	queryClient.setQueryData(["auth", "me"], { id: me.userId });
	const onChange = mock((_: string[] | undefined) => {});
	render(
		<QueryClientProvider client={queryClient}>
			<AssigneeFilter value={value} members={[me, alice]} onChange={onChange} />
			<button type="button">Outside</button>
		</QueryClientProvider>,
	);
	return { user: userEvent.setup(), onChange };
}

const trigger = () => screen.getByRole("combobox", { name: /^Assignee:/ });

describe("AssigneeFilter", () => {
	afterEach(cleanup);

	test("reads Anyone without a filter", () => {
		renderAssigneeFilter(undefined);
		expect(trigger().textContent).toBe("Assignee: Anyone");
	});

	test("choosing people and Unassigned updates the filter", async () => {
		const { user, onChange } = renderAssigneeFilter([UNASSIGNED]);
		await user.click(trigger());
		await user.click(screen.getByRole("option", { name: /Alice/ }));
		expect(onChange.mock.calls).toEqual([[[UNASSIGNED, alice.userId]]]);
	});

	test("typing searches by name or email", async () => {
		const { user } = renderAssigneeFilter(undefined);
		await user.click(trigger());
		await user.type(screen.getByLabelText("Search people"), "alice@");
		expect(screen.getAllByRole("option")).toHaveLength(1);
		expect(screen.getByRole("option", { name: /Alice/ })).toBeTruthy();
	});

	test("clicking outside closes the list and leaves focus where you clicked", async () => {
		const { user } = renderAssigneeFilter(undefined);
		await user.click(trigger());
		expect(document.activeElement).toBe(screen.getByLabelText("Search people"));

		const outside = screen.getByRole("button", { name: "Outside" });
		await user.click(outside);
		expect(trigger().getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(outside);
	});

	test("Tab closes the list without keeping focus on the trigger", async () => {
		const { user } = renderAssigneeFilter(undefined);
		await user.click(trigger());
		await user.tab();
		expect(trigger().getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).not.toBe(trigger());
	});
});
