import { describe, expect, test } from "bun:test";
import {
	applyPatch,
	type Patch,
	revertPatch,
	revertPatchIn,
} from "./optimistic";
import { byRank, moveProvisionally } from "./rank";

type Card = { id: string; state: string; rank: string; updatedAt: number };

const board = (): Card[] => [
	{ id: "a", state: "todo", rank: "a0", updatedAt: 0 },
	{ id: "b", state: "todo", rank: "a1", updatedAt: 0 },
	{ id: "c", state: "todo", rank: "a2", updatedAt: 0 },
];

const where = (cards: Card[], id: string) => {
	const card = cards.find((item) => item.id === id);
	return card && { state: card.state, rank: card.rank };
};

describe("revertPatch", () => {
	test("restores the previous value of a failed change", () => {
		const issue = { id: "1", title: "Old", labelIds: ["x"] };
		const { item, patch } = applyPatch(issue, {
			title: "New",
			labelIds: ["x", "y"],
		});
		expect(item).toEqual({ id: "1", title: "New", labelIds: ["x", "y"] });
		expect(revertPatch(item, patch)).toEqual(issue);
	});

	test("keeps a field another change has set since", () => {
		const first = applyPatch(
			{ title: "Old", state: "todo" },
			{
				title: "Mine",
				state: "doing",
			},
		);
		const later = { ...first.item, state: "done" };
		expect(revertPatch(later, first.patch)).toEqual({
			title: "Old",
			state: "done",
		});
	});

	test("restores a field whose saved value equals the change, though a new array", () => {
		const { item, patch } = applyPatch(
			{ labelIds: ["x"] },
			{ labelIds: ["y"] },
		);
		const saved = { ...item, labelIds: ["y"] };
		expect(revertPatch(saved, patch)).toEqual({ labelIds: ["x"] });
	});
});

describe("a failed board move", () => {
	test("puts the card back where it was", () => {
		const moved = moveProvisionally(board(), "a", {
			state: "doing",
			placement: { after: "c" },
			now: 1,
		});
		expect(where(moved.items, "a")?.state).toBe("doing");
		const patch = moved.patch as Patch;
		const undone = revertPatchIn(moved.items, "a", patch).sort(byRank);
		expect(undone).toEqual(board());
	});

	test("sets and then undoes the swimlane's field along with the state", () => {
		const cards = board().map((card) => ({
			...card,
			assignee: null as string | null,
		}));
		const moved = moveProvisionally(cards, "b", {
			state: "doing",
			fields: { assignee: "ana" },
			now: 1,
		});
		expect(moved.items.find((card) => card.id === "b")).toMatchObject({
			state: "doing",
			assignee: "ana",
			updatedAt: 1,
		});
		const undone = revertPatchIn(moved.items, "b", moved.patch as Patch);
		expect(undone).toEqual(cards);
	});

	test("after a saved first drag, a failed second drag keeps the first drag's result", () => {
		const first = moveProvisionally(board(), "a", {
			state: "doing",
			now: 1,
		});
		// The server saves the first drag.
		const saved = first.items.map((card) =>
			card.id === "a" ? { ...card, state: "doing", updatedAt: 2 } : card,
		);
		const second = moveProvisionally(saved, "a", {
			state: "done",
			placement: { before: "b" },
			now: 3,
		});
		const undone = revertPatchIn(second.items, "a", second.patch as Patch);
		expect(where(undone, "a")).toEqual({ state: "doing", rank: "a0" });
	});

	test("while two drags are in flight, the first one failing keeps the second", () => {
		const first = moveProvisionally(board(), "a", {
			state: "doing",
			now: 1,
		});
		const second = moveProvisionally(first.items, "c", {
			state: "done",
			placement: { before: "b" },
			now: 2,
		});
		const undone = revertPatchIn(second.items, "a", first.patch as Patch).sort(
			byRank,
		);
		expect(where(undone, "a")).toEqual({ state: "todo", rank: "a0" });
		expect(where(undone, "c")).toEqual(where(second.items, "c"));
	});

	test("a card dragged twice keeps the second drag when the first fails", () => {
		const first = moveProvisionally(board(), "a", {
			state: "doing",
			now: 1,
		});
		const second = moveProvisionally(first.items, "a", {
			state: "done",
			now: 2,
		});
		const undone = revertPatchIn(second.items, "a", first.patch as Patch);
		expect(where(undone, "a")?.state).toBe("done");
	});
});
