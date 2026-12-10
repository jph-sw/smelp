import { describe, expect, test } from "bun:test";
import { moveBlockedHint, moveBlockedReason } from "./state-move-permission";

const state = (
	movableBy: "everyone" | "admins" | "assignee" | "members",
	moverIds: string[] = [],
) => ({ id: "s1", name: "Done", movableBy, moverIds });

const member = { userId: "me", isAdmin: false };
const admin = { userId: "boss", isAdmin: true };

describe("moveBlockedHint", () => {
	test("everyone may move into a state that's open to everyone", () => {
		expect(moveBlockedHint(state("everyone"), member, null)).toBeNull();
	});

	test("project admins may always move", () => {
		for (const rule of ["admins", "assignee", "members"] as const) {
			expect(moveBlockedHint(state(rule), admin, null)).toBeNull();
		}
	});

	test("admins only blocks a member", () => {
		expect(moveBlockedHint(state("admins"), member, "me")).toBe("Admins only");
	});

	test("assignee lets only the item's assignee through", () => {
		expect(moveBlockedHint(state("assignee"), member, "me")).toBeNull();
		expect(moveBlockedHint(state("assignee"), member, "other")).toBe(
			"Assignee only",
		);
		expect(moveBlockedHint(state("assignee"), member, null)).toBe(
			"Assignee only",
		);
	});

	test("named members lets only the people named through", () => {
		expect(moveBlockedHint(state("members", ["me"]), member, null)).toBeNull();
		expect(moveBlockedHint(state("members", ["x"]), member, null)).toBe(
			"Named members only",
		);
	});
});

describe("moveBlockedReason", () => {
	test("names who can, like the API's error", () => {
		const members = [
			{ userId: "a", displayName: "Ann" },
			{ userId: "b", displayName: "Ben" },
		];
		expect(moveBlockedReason(state("admins"), members)).toBe(
			"Only project admins can move work items to Done.",
		);
		expect(moveBlockedReason(state("members", ["a", "b"]), members)).toBe(
			"Only Ann, Ben and project admins can move work items to Done.",
		);
	});
});
