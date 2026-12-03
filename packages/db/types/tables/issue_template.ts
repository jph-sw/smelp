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
