import { describe, expect, test } from "bun:test";
import type { tables } from "@smelp/db";
import { describeActivity } from "./describe-activity";

const priorityChange = (newValue: string | null) =>
	describeActivity(
		{
			action: "issue.updated",
			field: "priority",
			oldValue: "none",
			newValue,
		},
		[],
		[],
	);

const estimateChange = (oldValue: string | null, newValue: string | null) =>
	describeActivity(
		{ action: "issue.updated", field: "estimate", oldValue, newValue },
		[],
		[],
	);

const fieldChange = (
	fieldType: string,
	oldValue: string | null,
	newValue: string | null,
	reason: string | null = null,
) =>
	describeActivity(
		{
			action: "issue.custom_field_changed",
			field: "custom_field",
			fieldName: "Customer",
			fieldType,
			oldValue,
			newValue,
			reason,
		},
		[],
		[],
	);

describe("describeActivity", () => {
	test("describes setting, clearing and dropping a custom field value", () => {
		expect(fieldChange("text", null, "Acme")).toBe("set Customer to Acme");
		expect(fieldChange("text", "Acme", null)).toBe("cleared Customer");
		expect(fieldChange("checkbox", null, "Yes")).toBe("checked Customer");
		expect(fieldChange("checkbox", "Yes", "No")).toBe("unchecked Customer");
		expect(fieldChange("text", "Acme", null, "moved")).toBe(
			"dropped Customer (Acme) in the move: the new project has no matching field",
		);
	});

	test("names the item a copy was duplicated from", () => {
		const created = (field: string | null, relatedId: string | null) =>
			describeActivity(
				{ action: "created", field, oldValue: null, newValue: null, relatedId },
				[],
				[],
			);
		expect(created(null, null)).toBe("created this work item");
		expect(created("duplicate", "ABC-1")).toBe("duplicated this from ABC-1");
		expect(created("duplicate", null)).toBe(
			"duplicated this from another work item",
		);
	});

	test("describes setting, changing and removing the estimate", () => {
		expect(estimateChange(null, "5")).toBe("set the estimate to 5 points");
		expect(estimateChange(null, "1")).toBe("set the estimate to 1 point");
		expect(estimateChange("3", "5")).toBe(
			"changed the estimate from 3 to 5 points",
		);
		expect(estimateChange("5", null)).toBe("removed the estimate");
	});

	test("names a deleted state from the logged name", () => {
		const done = { id: "done", name: "Done" } as tables["state"];
		const move = (oldName: string | null) =>
			describeActivity(
				{
					action: "status_changed",
					field: "status",
					oldValue: "gone",
					newValue: "done",
					oldName,
					newName: "Done",
				},
				[done],
				[],
			);
		expect(move("Review")).toBe("moved this from Review to Done");
		expect(move(null)).toBe("moved this from a deleted state to Done");
	});

	test("names the pull request an edit unlinked", () => {
		expect(
			describeActivity(
				{
					action: "issue.pull_request_unlinked",
					field: "pull_request",
					oldValue: "6",
					newValue: null,
				},
				[],
				[],
			),
		).toBe("removed this work item from pull request #6");
	});

	test("names the new priority", () => {
		expect(priorityChange("high")).toBe("changed the priority to High");
		expect(priorityChange("none")).toBe("changed the priority to None");
	});

	test("falls back for a priority the web doesn't know", () => {
		expect(priorityChange("blocker")).toBe(
			"changed the priority to another priority",
		);
	});
});

describe("pull request activity", () => {
	const merged = (provider?: string) =>
		describeActivity(
			{
				action: "issue.pull_request_merged",
				field: "pull_request",
				oldValue: null,
				newValue: "12",
				provider,
			},
			[],
			[],
		);

	test("reads GitHub's as it always has, older events included", () => {
		expect(merged("github")).toBe("merged pull request #12");
		expect(merged()).toBe("merged pull request #12");
	});

	test("names GitLab's merge request and Gitea's forge", () => {
		expect(merged("gitlab")).toBe("merged merge request !12 on GitLab");
		expect(merged("gitea")).toBe("merged pull request #12 on Gitea or Forgejo");
	});
});

describe("release changes", () => {
	const release = (
		action: string,
		field: string,
		oldValue: string | null,
		newValue: string | null,
		reason: string | null = null,
	) => describeActivity({ action, field, oldValue, newValue, reason }, [], []);

	test("names the list and the release", () => {
		expect(release("issue.release_added", "fixRelease", null, "2.4")).toBe(
			"added the fix release 2.4",
		);
		expect(
			release("issue.release_removed", "affectsRelease", "2.3", null),
		).toBe("removed the affected release 2.3");
	});

	test("says why when a move or a deleted release took it off", () => {
		expect(
			release("issue.release_removed", "fixRelease", "2.4", null, "moved"),
		).toBe(
			"dropped the fix release 2.4 in the move: the new project has no release with that name",
		);
		expect(
			release("issue.release_removed", "fixRelease", "2.4", null, "deleted"),
		).toBe("deleted the release 2.4, taking it off this work item");
	});
});
