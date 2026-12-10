import { describe, expect, test } from "bun:test";
import { createBlock, type MoveBlock, stateChoices } from "./state-choices";
import { canMove } from "./state-moves";

type S = { id: string; isDefault: boolean };
const states: S[] = [
	{ id: "todo", isDefault: true },
	{ id: "doing", isDefault: false },
	{ id: "done", isDefault: false },
];
const ids = (list: { state: { id: string } }[]) =>
	list.map((choice) => choice.state.id);
const nobodyBlocked = () => null;
const item = (state: string, assignee: string | null = null) => ({
	state,
	assignee,
});

describe("stateChoices: allowed moves", () => {
	const rules = [
		{ from: "todo", to: "doing" },
		{ from: "doing", to: "done" },
	];
	const allowed = {
		canMove: (from: string, to: string) => canMove(rules, from, to),
		blocked: nobodyBlocked,
	};

	test("offers every state when the project sets no rules", () => {
		const choices = stateChoices(states, [item("todo")], {
			canMove: (from, to) => canMove([], from, to),
			blocked: nobodyBlocked,
		});
		expect(ids(choices)).toEqual(["todo", "doing", "done"]);
	});

	test("offers one item only the states it may move to, and its own", () => {
		expect(ids(stateChoices(states, [item("todo")], allowed))).toEqual([
			"todo",
			"doing",
		]);
	});

	test("offers several items only the states every one of them may move to", () => {
		const items = [item("todo"), item("doing")];
		expect(ids(stateChoices(states, items, allowed))).toEqual(["doing"]);
	});

	test("offers every state when nothing is selected", () => {
		expect(ids(stateChoices(states, [], allowed))).toEqual([
			"todo",
			"doing",
			"done",
		]);
	});
});

describe("stateChoices: who may move", () => {
	const adminsOnly: MoveBlock = { hint: "Admins only", reason: "Only…" };
	const assigneeOnly: MoveBlock = { hint: "Assignee only", reason: "Only…" };
	const rules = {
		canMove: () => true,
		// Done is for admins; Doing is for the item's assignee, who is "me".
		blocked: (state: S, assignee: string | null) =>
			state.id === "done"
				? adminsOnly
				: state.id === "doing" && assignee !== "me"
					? assigneeOnly
					: null,
	};

	test("blocks a state the person may not move the items into", () => {
		const choices = stateChoices(states, [item("todo", "me")], rules);
		expect(choices.map((choice) => choice.block)).toEqual([
			null,
			null,
			adminsOnly,
		]);
	});

	test("blocks a state when any one of the items may not move there", () => {
		const items = [item("todo", "me"), item("todo", "someone")];
		const doing = stateChoices(states, items, rules)[1];
		expect(doing?.block).toEqual(assigneeOnly);
	});

	test("ignores items already in the state", () => {
		const items = [item("todo", "me"), item("doing", "someone")];
		const doing = stateChoices(states, items, rules)[1];
		expect(doing?.block).toBeNull();
	});
});

describe("createBlock", () => {
	const adminsOnly: MoveBlock = { hint: "Admins only", reason: "Only…" };
	const blocked = () => adminsOnly;

	test("never blocks the default state, where new items land", () => {
		expect(
			createBlock({ id: "todo", isDefault: true }, null, blocked),
		).toBeNull();
	});

	test("blocks another state the person may not move items into", () => {
		expect(
			createBlock({ id: "done", isDefault: false }, null, blocked),
		).toEqual(adminsOnly);
	});
});
