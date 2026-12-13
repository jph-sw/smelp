import type { CustomFieldValue } from "@smelp/db";
import type { IssuePriority } from "./issue-priorities";

export type CreateIssueDraft = {
	title: string;
	description: string;
	// Empty until someone picks one, which leaves it to the project's first type.
	type: string;
	priority: IssuePriority;
	// Undefined until someone picks, which leaves it to the project's default
	// assignee. Null is a choice of nobody.
	assignee: string | null | undefined;
	labelIds: string[];
	// Undefined until the form picks one for the type, so a project's templates
	// that load late still fill a fresh draft. Null is a choice of no template.
	templateId: string | null | undefined;
};

/** The fields a work item template fills in. */
export type DraftTemplate = {
	id: string;
	type: string;
	description: string;
	priority: IssuePriority;
	labelIds: string[];
};

type DraftScope = { projectId: string; parentId?: string };

export const EMPTY_CREATE_ISSUE_DRAFT: CreateIssueDraft = {
	title: "",
	description: "",
	type: "",
	priority: "none",
	assignee: undefined,
	labelIds: [],
	templateId: undefined,
};

const drafts = new Map<string, CreateIssueDraft>();

const draftKey = ({ projectId, parentId }: DraftScope) =>
	JSON.stringify([projectId, parentId ?? null]);

const sameIds = (a: string[], b: string[]) =>
	a.length === b.length && a.every((id) => b.includes(id));

/** The template a type starts from: the first of that type, by name. */
export function defaultTemplateFor<T extends DraftTemplate>(
	templates: T[],
	type: string,
) {
	return templates.find((template) => template.type === type) ?? null;
}

/**
 * The fields to change when the draft moves from one template to another. A
 * field still empty, or still as the old template filled it, takes the new
 * template's value; anything the user wrote stays.
 */
export function switchDraftTemplate(
	draft: CreateIssueDraft,
	from: DraftTemplate | null,
	to: DraftTemplate | null,
): Partial<CreateIssueDraft> {
	const change: Partial<CreateIssueDraft> = { templateId: to?.id ?? null };
	if (draft.description === "" || draft.description === from?.description) {
		change.description = to?.description ?? "";
	}
	if (draft.priority === "none" || draft.priority === from?.priority) {
		change.priority = to?.priority ?? "none";
	}
	if (
		draft.labelIds.length === 0 ||
		(from && sameIds(draft.labelIds, from.labelIds))
	) {
		change.labelIds = to?.labelIds ?? [];
	}
	return change;
}

type FieldValues = Record<string, CustomFieldValue>;

const sameValue = (
	a: CustomFieldValue | undefined,
	b: CustomFieldValue | undefined,
) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Custom field values after moving from one template to another, by the same
 * rule as switchDraftTemplate: a field still empty, or still as the old
 * template set it, takes the new template's value.
 */
export function switchTemplateFieldValues(
	current: FieldValues,
	from: FieldValues,
	to: FieldValues,
): FieldValues {
	const next = { ...current };
	const ids = new Set([...Object.keys(from), ...Object.keys(to)]);
	for (const id of ids) {
		if (current[id] !== undefined && !sameValue(current[id], from[id]))
			continue;
		const value = to[id];
		if (value === undefined) delete next[id];
		else next[id] = value;
	}
	return next;
}

/**
 * Whether the draft holds nothing the user did: a template's own text doesn't
 * count, so a dialog it filled still closes without a draft to discard.
 */
export function isEmptyCreateIssueDraft(
	draft: CreateIssueDraft,
	template?: DraftTemplate | null,
) {
	return (
		draft.title === EMPTY_CREATE_ISSUE_DRAFT.title &&
		draft.description ===
			(template?.description ?? EMPTY_CREATE_ISSUE_DRAFT.description) &&
		draft.type === EMPTY_CREATE_ISSUE_DRAFT.type &&
		draft.priority ===
			(template?.priority ?? EMPTY_CREATE_ISSUE_DRAFT.priority) &&
		draft.assignee === EMPTY_CREATE_ISSUE_DRAFT.assignee &&
		sameIds(draft.labelIds, template?.labelIds ?? [])
	);
}

export function readCreateIssueDraft(scope: DraftScope) {
	return drafts.get(draftKey(scope)) ?? EMPTY_CREATE_ISSUE_DRAFT;
}

export function saveCreateIssueDraft(
	scope: DraftScope,
	draft: CreateIssueDraft,
	template?: DraftTemplate | null,
) {
	if (isEmptyCreateIssueDraft(draft, template)) {
		deleteCreateIssueDraft(scope);
	} else {
		drafts.set(draftKey(scope), draft);
	}
}

export function deleteCreateIssueDraft(scope: DraftScope) {
	drafts.delete(draftKey(scope));
}

export function clearCreateIssueDrafts() {
	drafts.clear();
}
