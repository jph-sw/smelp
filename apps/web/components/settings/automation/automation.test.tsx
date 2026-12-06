import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "#/test/dom";
import { describeRule, STARTING_POINTS } from "./automation";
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
};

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
		const [assign, urgent, done] = STARTING_POINTS.map((point) =>
			point.build(context, "u-ada"),
		);
		expect(assign?.trigger).toMatchObject({ toStateId: "s-doing" });
		expect(urgent?.actions).toEqual([{ type: "add_label", labelId: "l-hot" }]);
		expect(done?.trigger).toMatchObject({ toStateId: "s-done" });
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
});
