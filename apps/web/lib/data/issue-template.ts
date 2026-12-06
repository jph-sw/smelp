import type { CustomFieldValue } from "@smelp/db";
import type { QueryClient } from "@tanstack/react-query";
import { queryOptions } from "@tanstack/react-query";
import type { IssuePriority } from "../issue-priorities";
import type { IssueType } from "../issue-types";
import { orpc } from "../orpc";

export type IssueTemplate = Awaited<
	ReturnType<typeof orpc.issueTemplates.find>
>[number];

export const issueTemplatesQueryOptions = ({
	projectId,
}: {
	projectId: string;
}) =>
	queryOptions({
		queryKey: ["issue-templates", projectId],
		queryFn: () => orpc.issueTemplates.find({ projectId }),
	});

export const createIssueTemplate = (input: {
	projectId: string;
	name: string;
	type: IssueType;
	description?: string;
	priority?: IssuePriority;
	labelIds?: string[];
	customFields?: Record<string, CustomFieldValue | null>;
}) => orpc.issueTemplates.create(input);

export const updateIssueTemplate = (input: {
	id: string;
	name?: string;
	type?: IssueType;
	description?: string;
	priority?: IssuePriority;
	labelIds?: string[];
	/** Replaces every preset value. */
	customFields?: Record<string, CustomFieldValue | null>;
}) => orpc.issueTemplates.update(input);

export const deleteIssueTemplate = (input: { id: string }) =>
	orpc.issueTemplates.delete(input);

export const invalidateIssueTemplates = (
	queryClient: QueryClient,
	projectId: string,
) =>
	queryClient.invalidateQueries({ queryKey: ["issue-templates", projectId] });
