import { describe, expect, test } from "bun:test";
import { stateChoices } from "./state-choices";
import { canMove } from "./state-moves";

const states = [{ id: "todo" }, { id: "doing" }, { id: "done" }];
const ids = (list: { id: string }[]) => list.map((state) => state.id);

describe("stateChoices", () => {
	const rules = [
		{ from: "todo", to: "doing" },
		{ from: "doing", to: "done" },
	];
	const allowed = (from: string, to: string) => canMove(rules, from, to);

	test("offers every state when the project sets no rules", () => {
		const choices = stateChoices(states, [{ state: "todo" }], (from, to) =>
			canMove([], from, to),
		);
		expect(ids(choices)).toEqual(["todo", "doing", "done"]);
	});

	test("offers one item only the states it may move to, and its own", () => {
		expect(ids(stateChoices(states, [{ state: "todo" }], allowed))).toEqual([
			"todo",
			"doing",
		]);
	});

	test("offers several items only the states every one of them may move to", () => {
		const items = [{ state: "todo" }, { state: "doing" }];
		expect(ids(stateChoices(states, items, allowed))).toEqual(["doing"]);
	});

	test("offers every state when nothing is selected", () => {
		expect(ids(stateChoices(states, [], allowed))).toEqual(ids(states));
	});
});
