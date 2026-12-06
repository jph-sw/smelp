import type { IssuePriority, IssueType } from "./issue";

export type issue_template = {
	id: string;
	projectId: string;
	name: string;
	type: IssueType;
	/** Markdown, like an item's description. */
	description: string;
	priority: IssuePriority;
	createdAt: number;
	updatedAt: number;
};

export type issue_template_label = {
	templateId: string;
	labelId: string;
};

/** A custom field value a template presets, as JSON like custom_field_value.value. */
export type issue_template_field_value = {
	templateId: string;
	fieldId: string;
	value: string;
};
