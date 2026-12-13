import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

/** A project's work item types, in its order. The first is a new item's default. */
export const issueTypesQueryOptions = ({ projectId }: { projectId: string }) =>
	queryOptions({
		queryKey: ["issue-types", projectId],
		queryFn: () => orpc.issueTypes.find({ projectId }),
		staleTime: 5 * 60 * 1000,
	});

/** The types of every project in the workspace the viewer can read. */
export const workspaceIssueTypesQueryOptions = ({
	workspaceId,
}: {
	workspaceId: string;
}) =>
	queryOptions({
		queryKey: ["issue-types", "workspace", workspaceId],
		queryFn: () => orpc.issueTypes.findForWorkspace({ workspaceId }),
		staleTime: 5 * 60 * 1000,
	});
