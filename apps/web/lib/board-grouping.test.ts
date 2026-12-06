import { describe, expect, test } from "bun:test";
import {
	fieldGroupBy,
	groupChange,
	groupKeyOf,
	isGroupableField,
	isGroupBy,
	issueGroups,
} from "./board-grouping";
import type { IssuePriority } from "./issue-priorities";

const issue = (
	id: string,
	fields: Partial<{
		assignee: string | null;
		parentId: string | null;
		priority: IssuePriority;
		moduleId: string | null;
	}> = {},
) => ({
	id,
	title: `Title ${id}`,
	assignee: null,
	parentId: null,
	priority: "none" as IssuePriority,
	moduleId: null,
	...fields,
});

const context = {
	members: [
		{ userId: "u-zoe", displayName: "Zoe" },
		{ userId: "u-ana", displayName: "Ana" },
		{ userId: "u-ben", displayName: "Ben" },
	],
	modules: [
		{ id: "m-2", name: "Search" },
		{ id: "m-1", name: "Auth" },
	],
	issues: [
		{ id: "WEB-9", title: "Epic nine" },
		{ id: "WEB-3", title: "Epic three" },
	],
};

const labels = (groups: { label: string }[]) => groups.map((g) => g.label);

describe("issueGroups", () => {
	test("one group per assignee with items, by name, then Unassigned", () => {
		const issues = [
			issue("WEB-1", { assignee: "u-zoe" }),
			issue("WEB-2", { assignee: "u-ana" }),
			issue("WEB-4", { assignee: "u-zoe" }),
		];
		expect(labels(issueGroups(issues, "assignee", context))).toEqual([
			"Ana",
			"Zoe",
			"Unassigned",
		]);
	});

	test("keeps the empty group even when every item has a value", () => {
		expect(issueGroups([], "module", context)).toEqual([
			{ key: "none", value: null, label: "No module" },
		]);
	});

	test("orders parents by backlog order and modules by their list", () => {
		const issues = [
			issue("WEB-1", { parentId: "WEB-3", moduleId: "m-1" }),
			issue("WEB-2", { parentId: "WEB-9", moduleId: "m-2" }),
		];
		expect(labels(issueGroups(issues, "parent", context))).toEqual([
			"WEB-9 Epic nine",
			"WEB-3 Epic three",
			"No parent",
		]);
		expect(labels(issueGroups(issues, "module", context))).toEqual([
			"Search",
			"Auth",
			"No module",
		]);
	});

	test("runs priorities from urgent down, always ending with None", () => {
		const issues = [
			issue("WEB-1", { priority: "low" }),
			issue("WEB-2", { priority: "urgent" }),
		];
		expect(labels(issueGroups(issues, "priority", context))).toEqual([
			"Urgent",
			"Low",
			"None",
		]);
	});

	test("gives a value nothing names its own group", () => {
		const issues = [issue("WEB-1", { assignee: "u-gone" })];
		expect(labels(issueGroups(issues, "assignee", context))).toEqual([
			"u-gone",
			"Unassigned",
		]);
	});

	test("an item's key matches its group's key", () => {
		const item = issue("WEB-1", { assignee: "u-ana" });
		const [first] = issueGroups([item], "assignee", context);
		expect(groupKeyOf(item, "assignee")).toBe(first?.key as string);
		expect(groupKeyOf(issue("WEB-2"), "assignee")).toBe("none");
	});
});

describe("groupChange", () => {
	test("sets the grouped field, clearing it for the empty group", () => {
		expect(groupChange("assignee", "u-ana")).toEqual({ assignee: "u-ana" });
		expect(groupChange("assignee", null)).toEqual({ assignee: null });
		expect(groupChange("parent", "WEB-3")).toEqual({ parentId: "WEB-3" });
		expect(groupChange("module", null)).toEqual({ moduleId: null });
		expect(groupChange("priority", "high")).toEqual({ priority: "high" });
	});
});

describe("grouping by a custom field", () => {
	const fields = [
		{
			id: "tier",
			name: "Tier",
			type: "select",
			options: [
				{ id: "o-gold", name: "Gold" },
				{ id: "o-silver", name: "Silver" },
				{ id: "o-bronze", name: "Bronze" },
			],
		},
		{ id: "owner", name: "Owner", type: "person", options: [] },
	];
	const withValues = (id: string, customFields: Record<string, string>) => ({
		...issue(id),
		customFields,
	});
	const items = [
		withValues("WEB-1", { tier: "o-silver", owner: "u-zoe" }),
		withValues("WEB-2", { tier: "o-gold", owner: "u-ana" }),
		withValues("WEB-3", {}),
	];

	test("a select's groups follow its options, then No <field>", () => {
		const groups = issueGroups(items, fieldGroupBy("tier"), {
			...context,
			fields,
		});
		expect(labels(groups)).toEqual(["Gold", "Silver", "No Tier"]);
		expect(groups.map((g) => g.value)).toEqual(["o-gold", "o-silver", null]);
	});

	test("a person field's groups are members by name", () => {
		expect(
			labels(issueGroups(items, fieldGroupBy("owner"), { ...context, fields })),
		).toEqual(["Ana", "Zoe", "No Owner"]);
	});

	test("an item's key matches its group, and a change sets the field", () => {
		expect(groupKeyOf(items[0] as never, "field:tier")).toBe("=o-silver");
		expect(groupKeyOf(items[2] as never, "field:tier")).toBe("none");
		expect(groupChange("field:tier", "o-gold")).toEqual({
			customFields: { tier: "o-gold" },
		});
		expect(groupChange("field:tier", null)).toEqual({
			customFields: { tier: null },
		});
	});

	test("only single selects and person fields group, and field groupings parse", () => {
		expect(fields.map(isGroupableField)).toEqual([true, true]);
		expect(isGroupableField({ type: "multi_select" })).toBe(false);
		expect(isGroupBy("field:tier")).toBe(true);
		expect(isGroupBy("field:")).toBe(false);
		expect(isGroupBy("label")).toBe(false);
	});
});
