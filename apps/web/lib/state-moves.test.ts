import { describe, expect, test } from "bun:test";
import { canMove } from "./state-moves";

describe("canMove", () => {
	const rules = [{ from: "todo", to: "doing" }];

	test("allows every move when the project sets no rules", () => {
		expect(canMove([], "todo", "done")).toBe(true);
	});

	test("allows only the listed moves once there are rules", () => {
		expect(canMove(rules, "todo", "doing")).toBe(true);
		expect(canMove(rules, "todo", "done")).toBe(false);
		expect(canMove(rules, "doing", "todo")).toBe(false);
	});

	test("staying in the same state is never a move", () => {
		expect(canMove(rules, "done", "done")).toBe(true);
	});
});
