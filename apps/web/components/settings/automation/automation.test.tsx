import { afterEach, describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { automationRunsQueryOptions } from "#/lib/data/automation";
import { act, cleanup, fireEvent, render, screen, userEvent } from "#/test/dom";
import { describeRule, RunLog, STARTING_POINTS } from "./automation";
import { ACTIONS, type RuleContext } from "./registry";
import { type RuleDraft, RuleEditor } from "./rule-editor";

const context: RuleContext = {
	states: [
		{ id: "s-todo", name: "Todo", group: "unstarted" },
		{ id: "s-doing", name: "In Progress", group: "started" },
		{ id: "s-done", name: "Done", group: "completed" },
	],
	labels: [
		{ id: "l-docs", name: "docs" },
		{ id: "l-hot", name: "hot" },
	],
	members: [{ userId: "u-ada", displayName: "ada" }],
	cycles: [],
	modules: [],
	webhooks: [
		{ id: "w-chat", url: "https://chat.example.test/hook", active: true },
	],
	workspaceId: "team",
	projectId: "WEB",
};

async function renderInRouter(ui: ReactNode) {
	const router = createRouter({
		routeTree: createRootRoute({ component: () => ui }),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await act(() => router.load());
	render(<RouterProvider router={router} />);
	return userEvent.setup();
}

const editor = (initial: RuleDraft, onSubmit = (_draft: RuleDraft) => {}) => (
	<RuleEditor
		initial={initial}
		context={context}
		submitLabel="Add rule"
		pending={false}
		onSubmit={onSubmit}
		onCancel={() => {}}
	/>
);

describe("describeRule", () => {
	test("reads the trigger, condition and actions in order", () => {
		expect(
			describeRule(
				{
					trigger: { type: "item_created" },
					conditions: { query: "type:bug priority:urgent" },
					actions: [
						{ type: "add_label", labelId: "l-hot" },
						{ type: "set_assignee", userId: "u-ada" },
					],
				},
				context,
			),
		).toBe(
			"When an item is created, if it matches type:bug priority:urgent: add label hot, then assign it to ada.",
		);
	});

	test("names what's gone instead of an id", () => {
		expect(
			describeRule(
				{
					trigger: {
						type: "state_changed",
						fromStateId: null,
						toStateId: "s-gone",
					},
					conditions: {},
					actions: [{ type: "set_assignee", userId: "u-left" }],
				},
				context,
			),
		).toBe(
			"When an item moves to a deleted state: assign it to someone who left the project.",
		);
	});

	test("reads relation triggers, relation conditions and targets", () => {
		expect(
			describeRule(
				{
					trigger: { type: "sub_item_state_changed", toStateId: "s-done" },
					conditions: {
						query: "type:story",
						relations: [
							{ type: "all_sub_items_completed" },
							{ type: "no_open_blocker" },
						],
					},
					actions: [
						{ type: "set_state", stateId: "s-done" },
						{ type: "add_label", labelId: "l-hot", target: "parent" },
						{ type: "set_assignee", userId: null, target: "sub_items" },
						{ type: "set_due_date", dueDate: null, target: "blocked_items" },
					],
				},
				context,
			),
		).toBe(
			"When one of an item's sub-items moves to Done, if it matches type:story and all its sub-items are done and nothing blocks it any more: move it to Done, then add label hot on its parent, then unassign its sub-items, then clear the blocked items' due date.",
		);
		expect(
			describeRule(
				{
					trigger: { type: "blocker_completed" },
					conditions: { relations: [{ type: "has_open_blocker" }] },
					actions: [{ type: "add_comment", body: "Hi", target: "parent" }],
				},
				context,
			),
		).toBe(
			"When an item that blocks it is completed or cancelled, if something still blocks it: comment “Hi” on its parent.",
		);
	});

	test("reads schedules and due dates in server time, and notify and webhook actions", () => {
		const read = (
			trigger: RuleDraft["trigger"],
			actions: RuleDraft["actions"],
		) => describeRule({ trigger, conditions: {}, actions }, context);
		expect(
			read({ type: "schedule", frequency: "daily", hour: 9 }, [
				{ type: "notify", to: "assignee" },
			]),
		).toBe("When it's 09:00 server time, every day: notify its assignee.");
		expect(
			read({ type: "schedule", frequency: "weekly", weekday: 1, hour: 17 }, [
				{ type: "notify", to: "user", userId: "u-ada" },
				{ type: "notify", to: "watchers", target: "parent" },
			]),
		).toBe(
			"When it's 17:00 server time on a Monday: notify ada about it, then notify its parent's watchers.",
		);
		expect(
			read({ type: "due_date", days: 2, when: "before", hour: 8 }, [
				{ type: "send_webhook", webhookId: "w-chat" },
			]),
		).toBe(
			"When an item is due in 2 days, at 08:00 server time: send it to https://chat.example.test/hook.",
		);
		expect(
			read({ type: "due_date", days: 1, when: "after", hour: 0 }, [
				{ type: "send_webhook", webhookId: "w-gone" },
				{ type: "notify", to: "user", userId: "u-left" },
			]),
		).toBe(
			"When an item is 1 day past its due date, at 00:00 server time: send it to a deleted webhook, then notify someone who left the project about it.",
		);
		expect(
			read({ type: "due_date", days: 0, when: "before", hour: 9 }, [
				{ type: "notify", to: "reporter" },
			]),
		).toBe(
			"When an item is due today, at 09:00 server time: notify its reporter.",
		);
	});
});

describe("starting points", () => {
	test("each builds a rule the editor can save as it is", () => {
		for (const point of STARTING_POINTS) {
			const rule = point.build(context, "u-ada");
			for (const action of rule.actions) {
				const entry = ACTIONS[action.type] as (typeof ACTIONS)["add_comment"];
				expect(entry.complete(action as never, context)).toBe(true);
			}
		}
		const [assign, urgent, done, completeParent, startParent] =
			STARTING_POINTS.map((point) => point.build(context, "u-ada"));
		expect(assign?.trigger).toMatchObject({ toStateId: "s-doing" });
		expect(urgent?.actions).toEqual([{ type: "add_label", labelId: "l-hot" }]);
		expect(done?.trigger).toMatchObject({ toStateId: "s-done" });
		expect(completeParent).toMatchObject({
			trigger: { type: "sub_item_state_changed" },
			conditions: { relations: [{ type: "all_sub_items_completed" }] },
			actions: [{ type: "set_state", stateId: "s-done" }],
		});
		expect(startParent).toMatchObject({
			trigger: { type: "state_changed", toStateId: "s-doing" },
			actions: [{ type: "set_state", stateId: "s-doing", target: "parent" }],
		});
	});
});

describe("RuleEditor", () => {
	afterEach(cleanup);

	test("highlights the search's filters and submits the draft", () => {
		const onSubmit = mock((_draft: RuleDraft) => {});
		render(
			<RuleEditor
				initial={STARTING_POINTS[1]?.build(context, "u-ada") as never}
				context={context}
				submitLabel="Add rule"
				pending={false}
				onSubmit={onSubmit}
				onCancel={() => {}}
			/>,
		);
		const tokens = screen.getByRole("list", { name: "How the search reads" });
		expect(tokens.textContent).toBe("type:bugpriority:urgent");
		fireEvent.click(screen.getByRole("button", { name: "Add rule" }));
		expect(onSubmit.mock.calls).toEqual([
			[
				{
					name: "Label urgent bugs",
					trigger: { type: "item_created" },
					conditions: { query: "type:bug priority:urgent" },
					actions: [{ type: "add_label", labelId: "l-hot" }],
				},
			],
		]);
	});

	test("won't save without a name or with an empty comment", () => {
		render(
			<RuleEditor
				initial={{
					name: "",
					trigger: { type: "item_created" },
					conditions: {},
					actions: [{ type: "add_comment", body: "" }],
				}}
				context={context}
				submitLabel="Add rule"
				pending={false}
				onSubmit={() => {}}
				onCancel={() => {}}
			/>,
		);
		expect(screen.getByRole("button", { name: "Add rule" })).toHaveProperty(
			"disabled",
			true,
		);
		expect(screen.getByText("Give the rule a name.")).toBeTruthy();
	});

	test("a weekly schedule picks a weekday and says the hour is the server's", async () => {
		const onSubmit = mock((_draft: RuleDraft) => {});
		const user = await renderInRouter(
			editor(
				{
					name: "Weekly nudge",
					trigger: { type: "item_created" },
					conditions: {},
					actions: [{ type: "notify", to: "assignee" }],
				},
				onSubmit,
			),
		);
		await user.click(screen.getByRole("combobox", { name: "Trigger" }));
		await user.click(
			await screen.findByRole("option", { name: "On a schedule" }),
		);
		expect(
			screen.getByText(/The hour is in the server's time zone/),
		).toBeTruthy();
		expect(screen.queryByRole("combobox", { name: "Weekday" })).toBeNull();
		await user.click(screen.getByRole("combobox", { name: "How often" }));
		await user.click(await screen.findByRole("option", { name: "Every week" }));
		await user.click(screen.getByRole("combobox", { name: "Weekday" }));
		await user.click(await screen.findByRole("option", { name: "Friday" }));
		await user.click(
			screen.getByRole("combobox", { name: "Hour, in the server's time zone" }),
		);
		await user.click(await screen.findByRole("option", { name: "16:00" }));
		await user.click(screen.getByRole("combobox", { name: "Who to notify" }));
		await user.click(await screen.findByRole("option", { name: "ada" }));
		await user.click(screen.getByRole("button", { name: "Add rule" }));
		expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
			trigger: { type: "schedule", frequency: "weekly", weekday: 5, hour: 16 },
			actions: [{ type: "notify", to: "user", userId: "u-ada" }],
		});
	});

	test("a due-date trigger says the hour is the server's", async () => {
		await renderInRouter(
			editor({
				name: "Due soon",
				trigger: { type: "due_date", days: 1, when: "before", hour: 9 },
				conditions: {},
				actions: [{ type: "notify", to: "assignee" }],
			}),
		);
		expect(
			screen.getByText(/The hour is in the server's time zone/),
		).toBeTruthy();
		expect(
			screen.getByRole("combobox", { name: "Before or after" }).textContent,
		).toBe("Before the due date");
	});

	test("relation checks and the target picker reach the saved rule", async () => {
		const onSubmit = mock((_draft: RuleDraft) => {});
		const user = await renderInRouter(
			editor(
				{
					name: "Unblock",
					trigger: { type: "blocker_completed" },
					conditions: {},
					actions: [{ type: "set_state", stateId: "s-todo" }],
				},
				onSubmit,
			),
		);
		await user.click(
			screen.getByRole("checkbox", { name: "Something still blocks it" }),
		);
		await user.click(
			screen.getByRole("checkbox", { name: "Nothing blocks it any more" }),
		);
		expect(
			screen
				.getByRole("checkbox", { name: "Something still blocks it" })
				.getAttribute("aria-checked"),
		).toBe("false");
		await user.click(
			screen.getByRole("combobox", { name: "Which items step 1 changes" }),
		);
		await user.click(
			await screen.findByRole("option", { name: "Items it blocks" }),
		);
		await user.click(screen.getByRole("button", { name: "Add rule" }));
		expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
			conditions: { relations: [{ type: "no_open_blocker" }] },
			actions: [
				{ type: "set_state", stateId: "s-todo", target: "blocked_items" },
			],
		});
	});

	test("send to a webhook links to Webhooks when the project has none", async () => {
		const ui = (
			<RuleEditor
				initial={{
					name: "Forward",
					trigger: { type: "item_created" },
					conditions: {},
					actions: [{ type: "send_webhook", webhookId: "" }],
				}}
				context={{ ...context, webhooks: [] }}
				submitLabel="Add rule"
				pending={false}
				onSubmit={() => {}}
				onCancel={() => {}}
			/>
		);
		await renderInRouter(ui);
		expect(screen.getByText(/This project has no webhooks yet/)).toBeTruthy();
		expect(
			screen.getByRole("link", { name: "Webhooks" }).getAttribute("href"),
		).toBe("/team/settings/projects/WEB/webhooks");
		expect(screen.getByRole("button", { name: "Add rule" })).toHaveProperty(
			"disabled",
			true,
		);
	});
});

describe("RunLog", () => {
	afterEach(cleanup);

	test("shows a run's note next to its outcome", async () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { staleTime: Infinity, retry: false } },
		});
		queryClient.setQueryData(
			automationRunsQueryOptions({ projectId: "WEB", ruleId: "r1" }).queryKey,
			{
				pages: [
					{
						items: [
							{
								id: "run-1",
								ruleId: "r1",
								issueId: "WEB-7",
								createdAt: Date.now(),
								outcome: "success",
								error: null,
								depth: 1,
								note: "1 item in another project was skipped.",
							},
						],
						nextOffset: null,
					},
				],
				pageParams: [0],
			} as never,
		);
		await renderInRouter(
			<QueryClientProvider client={queryClient}>
				<RunLog projectId="WEB" ruleId="r1" workspaceId="team" />
			</QueryClientProvider>,
		);
		const log = screen.getByRole("list", { name: "Run log" });
		expect(log.textContent).toContain("WEB-7");
		expect(log.textContent).toContain(
			"Note: 1 item in another project was skipped.",
		);
	});
});
