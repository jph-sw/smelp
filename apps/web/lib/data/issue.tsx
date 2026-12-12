import type {
	CustomFieldValue,
	IssuePriority,
	IssueType,
	tables,
} from "@smelp/db";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { localDay } from "../due-date";
import { orpc } from "../orpc";
import type { ReactionEmoji } from "../reactions";
import { invalidateCycles } from "./cycle";
import { moduleQueryKeys } from "./module";
import { allPages } from "./pages";

export const issuesQueryOptions = ({ projectId }: { projectId: string }) =>
	queryOptions({
		queryKey: ["issues", projectId],
		queryFn: () => allPages(orpc.issues.find, { projectId }),
	});

export type MyIssueList = "assigned" | "created" | "watching";

// Every key starts with "my-issues", so invalidating that prefix refreshes all
// of the My work lists.
export const myIssuesQueryOptions = ({
	workspaceId,
	list = "assigned",
}: {
	workspaceId: string;
	list?: MyIssueList;
}) =>
	queryOptions({
		queryKey:
			list === "assigned"
				? ["my-issues", workspaceId]
				: ["my-issues", workspaceId, list],
		queryFn: () => allPages(orpc.issues.findMine, { workspaceId, list }),
	});

export const myDueIssuesQueryOptions = ({
	workspaceId,
	dueBy,
}: {
	workspaceId: string;
	dueBy: string;
}) =>
	queryOptions({
		queryKey: ["my-issues", workspaceId, "due", dueBy],
		queryFn: () => allPages(orpc.issues.findMyDue, { workspaceId, dueBy }),
	});

export const searchIssuesQueryOptions = ({
	workspaceId,
	query,
}: {
	workspaceId: string;
	query: string;
}) =>
	queryOptions({
		queryKey: ["issue-search", workspaceId, query, localDay()],
		queryFn: () =>
			orpc.issues.search({ workspaceId, query, today: localDay() }),
		// The server skips queries this short, so there's nothing to ask for.
		enabled: query.trim().length >= 2,
	});

export const recentIssuesQueryOptions = ({
	workspaceId,
	ids,
	enabled,
}: {
	workspaceId: string;
	ids: string[];
	enabled: boolean;
}) =>
	queryOptions({
		queryKey: ["recent-issues", workspaceId, ids],
		queryFn: () => orpc.issues.findByIds({ workspaceId, ids }),
		enabled: enabled && ids.length > 0,
	});

export type WorkItemKeyLink = Awaited<
	ReturnType<typeof orpc.issues.resolveKeys>
>[number];

export const workItemKeyLinksQueryOptions = ({ keys }: { keys: string[] }) =>
	queryOptions({
		queryKey: ["work-item-key-links", keys],
		queryFn: () => orpc.issues.resolveKeys({ keys }),
		enabled: keys.length > 0,
	});

export const issueQueryOptions = ({ issueId }: { issueId: string }) =>
	queryOptions({
		queryKey: ["issue", issueId],
		queryFn: () => orpc.issue.find({ issueId }),
	});

export const watchersQueryOptions = ({ issueId }: { issueId: string }) =>
	queryOptions({
		queryKey: ["watchers", issueId],
		queryFn: () => orpc.issue.watchers({ issueId }),
	});

export const setWatching = (input: { issueId: string; watching: boolean }) =>
	orpc.issue.setWatching(input);

export const addWatcher = (input: { issueId: string; userId: string }) =>
	orpc.issue.addWatcher(input);

export const commentsQueryOptions = ({ issueId }: { issueId: string }) =>
	queryOptions({
		queryKey: ["comments", issueId],
		queryFn: () => allPages(orpc.comments.find, { issueId }),
	});

export const issueActivityQueryOptions = ({ issueId }: { issueId: string }) =>
	queryOptions({
		queryKey: ["activity", issueId],
		queryFn: () => orpc.activity.findForIssue({ issueId }),
	});

export const updateIssue = (input: {
	id: string;
	state?: string;
	title?: string;
	description?: string;
	// The description the edit started from: the save is refused if it changed.
	baseDescription?: string;
	type?: IssueType;
	priority?: IssuePriority;
	assignee?: string | null;
	parentId?: string | null;
	moduleId?: string | null;
	cycleId?: string | null;
	dueDate?: string | null;
	estimate?: number | null;
	/** Values by field id; null clears one. */
	customFields?: Record<string, CustomFieldValue | null>;
	/** Release ids; a list replaces the item's list of that kind. */
	fixReleaseIds?: string[];
	affectsReleaseIds?: string[];
	/** Why a completed or cancelled item was closed. */
	resolutionId?: string;
	before?: string;
	after?: string;
}) => orpc.issue.update(input);

// An item's change shows on its own page, in its activity, in My work and in the
// progress of its cycle and module, wherever the change was made. The project's
// item list is left to the caller, which may hold an optimistic copy of it.
export const invalidateItemChange = (
	queryClient: QueryClient,
	{ projectId, issueId }: { projectId: string; issueId?: string },
) =>
	Promise.all([
		invalidateItemPages(queryClient, issueId),
		invalidateProjectRollups(queryClient, projectId),
	]);

// The item's own page and activity. These pages are usually closed when the
// change is made elsewhere, and a closed page shows its cached copy first when it
// opens again, so they refetch now rather than on open.
export const invalidateItemPages = (
	queryClient: QueryClient,
	issueId?: string,
) =>
	Promise.all(
		[
			issueId ? ["issue", issueId] : ["issue"],
			issueId ? ["activity", issueId] : ["activity"],
		].map((queryKey) =>
			queryClient.invalidateQueries({ queryKey, refetchType: "all" }),
		),
	);

// What sums up many items at once: my items and the project's cycles,
// modules and releases. A batch of changes refreshes these once, after the last one.
export const invalidateProjectRollups = (
	queryClient: QueryClient,
	projectId: string,
) =>
	Promise.all([
		queryClient.invalidateQueries({
			queryKey: ["my-issues"],
			refetchType: "all",
		}),
		...moduleQueryKeys(projectId).map((queryKey) =>
			queryClient.invalidateQueries({ queryKey }),
		),
		invalidateCycles(queryClient, projectId),
		queryClient.invalidateQueries({ queryKey: ["release"] }),
	]);

export const deleteIssue = ({ id }: { id: string }) =>
	orpc.issue.delete({ id });

// A project's deleted items, newest first. Only people who can edit the
// project can read them.
export const trashQueryOptions = ({ projectId }: { projectId: string }) =>
	queryOptions({
		queryKey: ["trash", projectId],
		queryFn: () => allPages(orpc.issue.findTrashed, { projectId }),
	});

export type TrashedIssue = Awaited<
	ReturnType<typeof orpc.issue.findTrashed>
>["items"][number];

export const restoreIssue = ({ id }: { id: string }) =>
	orpc.issue.restore({ id });

export const purgeIssue = ({ id }: { id: string }) => orpc.issue.purge({ id });

export const bulkRestoreIssues = (input: {
	projectId: string;
	ids: string[];
}) => orpc.issues.bulkRestore(input);

// Back from the trash, an item shows on the board, in My work, in its cycle's
// and module's progress, on its own page and in the trash list.
export const invalidateRestored = (
	queryClient: QueryClient,
	{ projectId, issueIds }: { projectId: string; issueIds: string[] },
) =>
	Promise.all([
		queryClient.invalidateQueries({ queryKey: ["issues", projectId] }),
		queryClient.invalidateQueries({ queryKey: ["trash", projectId] }),
		invalidateProjectRollups(queryClient, projectId),
		...issueIds.map((issueId) => invalidateItemPages(queryClient, issueId)),
	]);

export const duplicateIssue = ({ id }: { id: string }) =>
	orpc.issue.duplicate({ id });

export const moveIssue = (input: { id: string; projectId: string }) =>
	orpc.issue.move(input);

export type BulkChange = Omit<
	Parameters<typeof orpc.issues.bulkUpdate>[0],
	"projectId" | "ids"
>;

export const bulkUpdateIssues = (
	input: Parameters<typeof orpc.issues.bulkUpdate>[0],
) => orpc.issues.bulkUpdate(input);

export const bulkDeleteIssues = (input: { projectId: string; ids: string[] }) =>
	orpc.issues.bulkDelete(input);

export const linksQueryOptions = ({ issueId }: { issueId: string }) =>
	queryOptions({
		queryKey: ["links", issueId],
		queryFn: () => orpc.links.find({ issueId }),
	});

export const createLink = (input: {
	issueId: string;
	url: string;
	title?: string;
}) => orpc.links.create(input);

export const updateLink = (input: {
	id: string;
	url: string;
	title?: string;
}) => orpc.links.update(input);

export const deleteLink = ({ id }: { id: string }) => orpc.links.delete({ id });

export const workLogsQueryOptions = ({ issueId }: { issueId: string }) =>
	queryOptions({
		queryKey: ["work-logs", issueId],
		queryFn: () => orpc.workLogs.find({ issueId }),
	});

export const createWorkLog = (input: {
	issueId: string;
	minutes: number;
	day: string;
	note?: string;
}) => orpc.workLogs.create(input);

export const updateWorkLog = (input: {
	id: string;
	minutes?: number;
	day?: string;
	note?: string;
}) => orpc.workLogs.update(input);

export const deleteWorkLog = ({ id }: { id: string }) =>
	orpc.workLogs.delete({ id });

export const createComment = (input: {
	issueId: string;
	body: string;
	replyToId?: string;
}) => orpc.comments.create(input);

export const updateComment = (input: { commentId: string; body: string }) =>
	orpc.comments.update(input);

export const deleteComment = ({ id }: { id: string }) =>
	orpc.comments.delete({ id });

export const attachmentsQueryOptions = ({ issueId }: { issueId: string }) =>
	queryOptions({
		queryKey: ["attachments", issueId],
		queryFn: () => orpc.attachments.find({ issueId }),
	});

export const deleteAttachment = ({ id }: { id: string }) =>
	orpc.attachments.delete({ id });

export const attachmentLimitsQueryOptions = queryOptions({
	queryKey: ["attachment-limits"],
	queryFn: () => orpc.attachments.limits(),
	staleTime: Number.POSITIVE_INFINITY,
});

export type UploadedAttachment = Omit<tables["attachment"], "storageKey">;

// Its message is written for the user, like the server's own refusals.
export class AttachmentUploadError extends Error {}

// Not an RPC call, because the file goes up as a plain multipart request.
export async function uploadAttachment(input: {
	issueId: string;
	commentId?: string;
	file: File;
}): Promise<UploadedAttachment> {
	const query = new URLSearchParams({ issueId: input.issueId });
	if (input.commentId) query.set("commentId", input.commentId);
	const body = new FormData();
	body.set("file", input.file);

	let response: Response;
	try {
		response = await fetch(`/api/attachments?${query}`, {
			method: "POST",
			// The server only takes uploads that carry this, which a page on another
			// site can't add.
			headers: { "X-Smelp-Upload": "1" },
			body,
			credentials: "include",
		});
	} catch {
		throw new AttachmentUploadError(
			"The upload failed. Check your connection.",
		);
	}
	if (!response.ok) {
		const message = (await response.text().catch(() => "")).slice(0, 200);
		throw new AttachmentUploadError(message || "The upload failed.");
	}
	return response.json();
}

export const setReaction = (input: {
	commentId: string;
	emoji: ReactionEmoji;
	reacted: boolean;
}) => orpc.comments.setReaction(input);

export const issueRelationsQueryOptions = ({ issueId }: { issueId: string }) =>
	queryOptions({
		queryKey: ["issue-relations", issueId],
		queryFn: () => orpc.issueRelations.find({ issueId }),
	});

export const addIssueRelation = (input: {
	issueId: string;
	relatedId: string;
	kind: "blocks" | "blocked_by" | "relates" | "duplicates" | "duplicated_by";
}) => orpc.issueRelations.add(input);

export const removeIssueRelation = (input: { issueId: string; id: string }) =>
	orpc.issueRelations.remove(input);
