import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	type CreateIssueDraft,
	clearCreateIssueDrafts,
	type DraftTemplate,
	defaultTemplateFor,
	deleteCreateIssueDraft,
	EMPTY_CREATE_ISSUE_DRAFT,
	isEmptyCreateIssueDraft,
	readCreateIssueDraft,
	saveCreateIssueDraft,
	switchDraftTemplate,
	switchTemplateFieldValues,
} from "./create-issue-draft";

const project = { projectId: "project-1" };
const draft: CreateIssueDraft = {
	...EMPTY_CREATE_ISSUE_DRAFT,
	title: "Fix login",
	description: "It loops.",
};

describe("create issue drafts", () => {
	beforeEach(clearCreateIssueDrafts);
	afterEach(clearCreateIssueDrafts);

	test("a project without a draft reads as empty", () => {
		expect(readCreateIssueDraft(project)).toEqual(EMPTY_CREATE_ISSUE_DRAFT);
	});

	test("a saved draft reads back", () => {
		saveCreateIssueDraft(project, draft);
		expect(readCreateIssueDraft(project)).toEqual(draft);
	});

	test("each project keeps its own draft", () => {
		saveCreateIssueDraft(project, draft);
		expect(readCreateIssueDraft({ projectId: "project-2" })).toEqual(
			EMPTY_CREATE_ISSUE_DRAFT,
		);
	});

	test("a sub-item draft is separate from the project's draft", () => {
		const child = { projectId: "project-1", parentId: "SMELP-3" };
		const childDraft = { ...draft, title: "Child" };
		saveCreateIssueDraft(project, draft);
		saveCreateIssueDraft(child, childDraft);
		expect(readCreateIssueDraft(project)).toEqual(draft);
		expect(readCreateIssueDraft(child)).toEqual(childDraft);
		expect(
			readCreateIssueDraft({ projectId: "project-1", parentId: "SMELP-4" }),
		).toEqual(EMPTY_CREATE_ISSUE_DRAFT);
	});

	test("emptying a draft by hand removes it", () => {
		saveCreateIssueDraft(project, draft);
		saveCreateIssueDraft(project, { ...EMPTY_CREATE_ISSUE_DRAFT });
		expect(readCreateIssueDraft(project)).toEqual(EMPTY_CREATE_ISSUE_DRAFT);
	});

	test("a non-text choice alone is kept", () => {
		const choice = { ...EMPTY_CREATE_ISSUE_DRAFT, priority: "high" as const };
		saveCreateIssueDraft(project, choice);
		expect(readCreateIssueDraft(project)).toEqual(choice);
	});

	test("deleting removes only that draft", () => {
		const other = { projectId: "project-2" };
		saveCreateIssueDraft(project, draft);
		saveCreateIssueDraft(other, draft);
		deleteCreateIssueDraft(project);
		expect(readCreateIssueDraft(project)).toEqual(EMPTY_CREATE_ISSUE_DRAFT);
		expect(readCreateIssueDraft(other)).toEqual(draft);
	});

	test("clearing removes every draft", () => {
		const other = { projectId: "project-2" };
		saveCreateIssueDraft(project, draft);
		saveCreateIssueDraft(other, draft);
		clearCreateIssueDrafts();
		expect(readCreateIssueDraft(project)).toEqual(EMPTY_CREATE_ISSUE_DRAFT);
		expect(readCreateIssueDraft(other)).toEqual(EMPTY_CREATE_ISSUE_DRAFT);
	});
});

describe("create issue templates", () => {
	const bug: DraftTemplate = {
		id: "bug",
		type: "bug",
		description: "Steps",
		priority: "high",
		labelIds: ["a", "b"],
	};
	const crash: DraftTemplate = {
		id: "crash",
		type: "bug",
		description: "Stack trace",
		priority: "urgent",
		labelIds: ["c"],
	};

	test("a type defaults to its first template", () => {
		expect(defaultTemplateFor([bug, crash], "bug")).toBe(bug);
		expect(defaultTemplateFor([bug, crash], "story")).toBeNull();
	});

	test("an empty draft takes every field of the template", () => {
		expect(switchDraftTemplate(EMPTY_CREATE_ISSUE_DRAFT, null, bug)).toEqual({
			templateId: "bug",
			description: "Steps",
			priority: "high",
			labelIds: ["a", "b"],
		});
	});

	test("fields the old template filled follow the new one", () => {
		const filled = {
			...EMPTY_CREATE_ISSUE_DRAFT,
			...switchDraftTemplate(EMPTY_CREATE_ISSUE_DRAFT, null, bug),
		};
		expect(
			switchDraftTemplate({ ...filled, labelIds: ["b", "a"] }, bug, crash),
		).toEqual({
			templateId: "crash",
			description: "Stack trace",
			priority: "urgent",
			labelIds: ["c"],
		});
		expect(switchDraftTemplate(filled, bug, null)).toEqual({
			templateId: null,
			description: "",
			priority: "none",
			labelIds: [],
		});
	});

	test("what the user changed stays", () => {
		const draft = {
			...EMPTY_CREATE_ISSUE_DRAFT,
			description: "Mine",
			priority: "low" as const,
			labelIds: ["z"],
		};
		expect(switchDraftTemplate(draft, bug, crash)).toEqual({
			templateId: "crash",
		});
	});

	test("a draft holding only its template's text counts as empty", () => {
		const filled = {
			...EMPTY_CREATE_ISSUE_DRAFT,
			...switchDraftTemplate(EMPTY_CREATE_ISSUE_DRAFT, null, {
				...bug,
				type: "task",
			}),
		};
		expect(isEmptyCreateIssueDraft(filled, { ...bug, type: "task" })).toBe(
			true,
		);
		expect(isEmptyCreateIssueDraft(filled)).toBe(false);
		saveCreateIssueDraft(project, filled, { ...bug, type: "task" });
		expect(readCreateIssueDraft(project)).toEqual(EMPTY_CREATE_ISSUE_DRAFT);
	});
});

describe("template field values", () => {
	test("values the old template set, or none, follow the new template", () => {
		const from = { severity: "high", customer: "Acme" };
		const to = { severity: "low", score: 3 };
		expect(switchTemplateFieldValues({}, {}, from)).toEqual(from);
		expect(
			switchTemplateFieldValues(
				{ severity: "high", customer: "Globex", platforms: ["web"] },
				from,
				to,
			),
		).toEqual({
			severity: "low",
			customer: "Globex",
			platforms: ["web"],
			score: 3,
		});
		expect(switchTemplateFieldValues({ ...from }, from, {})).toEqual({});
	});
});
