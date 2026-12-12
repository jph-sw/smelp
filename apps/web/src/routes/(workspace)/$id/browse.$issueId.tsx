import { Layers02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { IssueAttachments } from "#/components/issue/attachments";
import { CopyItemMenu } from "#/components/issue/copy-item-menu";
import { IssueActivity } from "#/components/issue/issue-activity";
import { IssueApprovals } from "#/components/issue/issue-approvals";
import {
	descriptionConflict,
	IssueDescription,
} from "#/components/issue/issue-description";
import { IssueLinks } from "#/components/issue/issue-links";
import { IssueProperties } from "#/components/issue/issue-properties";
import { IssueRelations } from "#/components/issue/issue-relations";
import { IssueTypeIcon } from "#/components/issue/issue-type-icon";
import { SubItems } from "#/components/issue/sub-items";
import { WatchersMenu } from "#/components/issue/watchers-menu";
import { ArchivedBanner } from "#/components/project/archived-banner";
import { ProjectHeader } from "#/components/project/project-header";
import { WorkItemKeyLinksProvider } from "#/components/rich-text/work-item-key-links";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "#/components/ui/breadcrumb";
import { Textarea } from "#/components/ui/textarea";
import { useRequiredFieldsGate } from "#/components/workflow/use-required-fields-gate";
import { useItemTrail } from "#/hooks/use-item-trail";
import { useMediaQuery } from "#/hooks/use-media-query";
import { usePageTitle } from "#/hooks/use-page-title";
import { recallBoardSearch } from "#/lib/board-filters";
import {
	customFieldsQueryOptions,
	mergeCustomFieldValues,
} from "#/lib/data/custom-field";
import { cyclesQueryOptions } from "#/lib/data/cycle";
import { githubRefsQueryOptions } from "#/lib/data/github";
import {
	attachmentsQueryOptions,
	commentsQueryOptions,
	invalidateItemChange,
	issueActivityQueryOptions,
	issueQueryOptions,
	issueRelationsQueryOptions,
	issuesQueryOptions,
	linksQueryOptions,
	updateIssue,
} from "#/lib/data/issue";
import { labelsQueryOptions } from "#/lib/data/label";
import { modulesQueryOptions } from "#/lib/data/module";
import { markIssueNotificationRead } from "#/lib/data/notifications";
import { joinProject, projectQueryOptions } from "#/lib/data/project";
import {
	ensureProjectAccessData,
	projectMembersQueryOptions,
	useProjectAccess,
} from "#/lib/data/project-members";
import { releasesQueryOptions } from "#/lib/data/release";
import { statesQueryOptions } from "#/lib/data/state";
import { toastError } from "#/lib/errors";
import { applyPatch, type Patch, revertPatch } from "#/lib/optimistic";
import { recordRecentIssue } from "#/lib/recent-issues";
import { cn } from "#/lib/utils";
import { useWorkspaceViewer } from "#/lib/workspace-viewer";

export const Route = createFileRoute("/(workspace)/$id/browse/$issueId")({
	component: RouteComponent,
	validateSearch: (search: Record<string, unknown>): { comment?: string } => ({
		comment:
			typeof search.comment === "string" && search.comment
				? search.comment
				: undefined,
	}),
	loader: async ({
		context: { queryClient },
		params: { id: workspaceId, issueId },
	}) => {
		const ensureProject = (projectId: string) =>
			Promise.all([
				ensureProjectAccessData(queryClient, projectId),
				queryClient.ensureQueryData(statesQueryOptions({ projectId })),
				queryClient.ensureQueryData(issuesQueryOptions({ projectId })),
				queryClient.ensureQueryData(modulesQueryOptions({ projectId })),
				queryClient.ensureQueryData(cyclesQueryOptions({ projectId })),
				queryClient.ensureQueryData(labelsQueryOptions({ projectId })),
				queryClient.ensureQueryData(customFieldsQueryOptions({ projectId })),
				queryClient.ensureQueryData(releasesQueryOptions({ projectId })),
			]);
		// An item's key is its project's id and a number, so the project's data
		// loads alongside the item instead of after it.
		const keyProjectId = issueId.slice(0, issueId.lastIndexOf("-"));
		const found = queryClient.ensureQueryData(issueQueryOptions({ issueId }));
		const loaded = Promise.all([
			found,
			queryClient.ensureQueryData(commentsQueryOptions({ issueId })),
			queryClient.ensureQueryData(linksQueryOptions({ issueId })),
			queryClient.ensureQueryData(githubRefsQueryOptions({ issueId })),
			queryClient.ensureQueryData(issueActivityQueryOptions({ issueId })),
			queryClient.ensureQueryData(attachmentsQueryOptions({ issueId })),
			queryClient.ensureQueryData(issueRelationsQueryOptions({ issueId })),
			ensureProject(keyProjectId),
		]);
		// Awaited below, unless the page redirects first.
		loaded.catch(() => {});
		// The old key of an item that moved to another project finds it, so the
		// page goes to its key now.
		const issue = await found;
		if (issue.id !== issueId) {
			queryClient.removeQueries({ queryKey: ["issue", issueId], exact: true });
			throw redirect({
				to: "/$id/browse/$issueId",
				params: { id: workspaceId, issueId: issue.id },
				search: true,
				replace: true,
			});
		}
		await loaded;
		if (issue.projectId !== keyProjectId) await ensureProject(issue.projectId);
	},
});

// A field that saves when you leave it. It stays uncontrolled so a background
// refetch can't overwrite what someone is typing.
function EditableText({
	value,
	label,
	placeholder,
	className,
	singleLine,
	required,
	onSave,
}: {
	value: string;
	label: string;
	placeholder?: string;
	className?: string;
	singleLine?: boolean;
	required?: boolean;
	// `revert` puts `value` back in the field. Call it when the save fails: a
	// failure in the same tick as the optimistic update leaves `value` unchanged,
	// so the effect below never fires.
	onSave: (value: string, revert: () => void) => void;
}) {
	const ref = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		if (ref.current && document.activeElement !== ref.current) {
			ref.current.value = value;
		}
	}, [value]);

	return (
		<Textarea
			ref={ref}
			aria-label={label}
			placeholder={placeholder}
			defaultValue={value}
			className={cn(
				"min-h-0 rounded-sm border-transparent bg-transparent px-1 py-0.5 hover:border-input focus-visible:bg-transparent md:text-[length:inherit] dark:bg-transparent",
				className,
			)}
			onBlur={(event) => {
				const next = singleLine
					? event.target.value.trim()
					: event.target.value;
				if (required && !next) {
					event.target.value = value;
					return;
				}
				if (next !== value) {
					const field = event.target;
					onSave(next, () => {
						if (document.activeElement !== field) field.value = value;
					});
				}
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					event.currentTarget.value = value;
					event.currentTarget.blur();
				}
				if (
					event.key === "Enter" &&
					(singleLine || event.metaKey || event.ctrlKey)
				) {
					event.preventDefault();
					event.currentTarget.blur();
				}
			}}
		/>
	);
}

function RouteComponent() {
	const { id: workspaceId, issueId } = Route.useParams();
	const { comment: targetCommentId } = Route.useSearch();
	const queryClient = useQueryClient();

	const { data: issue } = useSuspenseQuery(issueQueryOptions({ issueId }));
	usePageTitle(issue.title);
	useItemTrail(workspaceId, issue.id);
	const { data: states } = useSuspenseQuery(
		statesQueryOptions({ projectId: issue.projectId }),
	);
	const { data: projectIssues } = useSuspenseQuery(
		issuesQueryOptions({ projectId: issue.projectId }),
	);
	const { data: modules } = useSuspenseQuery(
		modulesQueryOptions({ projectId: issue.projectId }),
	);
	const { data: cycles } = useSuspenseQuery(
		cyclesQueryOptions({ projectId: issue.projectId }),
	);
	const { data: labels } = useSuspenseQuery(
		labelsQueryOptions({ projectId: issue.projectId }),
	);
	const { data: customFields } = useSuspenseQuery(
		customFieldsQueryOptions({ projectId: issue.projectId }),
	);
	const { data: releases } = useSuspenseQuery(
		releasesQueryOptions({ projectId: issue.projectId }),
	);
	const {
		user,
		members,
		canWrite,
		canManage,
		canComment,
		canJoin,
		isArchived,
	} = useProjectAccess(issue.projectId);
	const { data: project } = useSuspenseQuery(
		projectQueryOptions({ projectId: issue.projectId }),
	);
	const timeTracking = project.timeTracking === 1;
	const isPublic = useWorkspaceViewer().mode === "public";
	// The properties sit beside the content from Tailwind's lg breakpoint, and
	// between its sections below it.
	const wide = useMediaQuery("(min-width: 64rem)");

	// Opening an item reads its notification.
	useEffect(() => {
		if (isPublic) return;
		markIssueNotificationRead(issueId)
			.then(() =>
				Promise.all([
					queryClient.invalidateQueries({ queryKey: ["notifications"] }),
					queryClient.invalidateQueries({ queryKey: ["notification-count"] }),
				]),
			)
			.catch(() => {});
	}, [issueId, isPublic, queryClient]);

	const userId = user?.id;
	useEffect(() => {
		if (!isPublic) recordRecentIssue(userId, workspaceId, issue.id);
	}, [userId, workspaceId, issue.id, isPublic]);

	const { mutate: join, isPending: isJoining } = useMutation({
		mutationFn: () => joinProject({ projectId: issue.projectId }),
		onSuccess: () =>
			Promise.all([
				queryClient.invalidateQueries({
					queryKey: projectMembersQueryOptions({ projectId: issue.projectId })
						.queryKey,
				}),
				queryClient.invalidateQueries({ queryKey: ["projects", workspaceId] }),
			]),
		onError: (e) => toastError(e, "Couldn't join the project."),
	});

	const { mutate: update, mutateAsync: updateAsync } = useMutation({
		mutationFn: (changes: Omit<Parameters<typeof updateIssue>[0], "id">) =>
			updateIssue({ id: issue.id, ...changes }),
		// Shown at once, so a saved description doesn't flash its old text before
		// the refetch below.
		onMutate: async ({ baseDescription: _base, ...changes }) => {
			const { queryKey } = issueQueryOptions({ issueId: issue.id });
			await queryClient.cancelQueries({ queryKey });
			let patch: Patch | undefined;
			queryClient.setQueryData(queryKey, (current) => {
				if (!current) return current;
				// A value change names only its own fields; the rest stay.
				const patched = applyPatch(
					current,
					changes.customFields
						? {
								...changes,
								customFields: mergeCustomFieldValues(
									current.customFields,
									changes.customFields,
								),
							}
						: changes,
				);
				patch = patched.patch;
				return patched.item;
			});
			return { patch };
		},
		onError: (e, _changes, context) => {
			// The description shows its own warning, with both texts.
			if (descriptionConflict(e) === null) {
				toastError(e, "Couldn't save your change.");
			}
			const patch = context?.patch;
			if (!patch) return;
			queryClient.setQueryData(
				issueQueryOptions({ issueId: issue.id }).queryKey,
				(current) => current && revertPatch(current, patch),
			);
		},
		onSettled: () =>
			Promise.all([
				invalidateItemChange(queryClient, {
					projectId: issue.projectId,
					issueId: issue.id,
				}),
				...[
					["watchers", issue.id],
					["issues", issue.projectId],
				].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
			]),
	});

	// A move into a state that asks for fields the item lacks asks for them first.
	const gate = useRequiredFieldsGate(issue.projectId);

	// Moving an item below its own sub-items would make a loop, so those aren't offered.
	const descendants = new Set<string>([issue.id]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const item of projectIssues) {
			if (
				item.parentId &&
				descendants.has(item.parentId) &&
				!descendants.has(item.id)
			) {
				descendants.add(item.id);
				grew = true;
			}
		}
	}
	const parentOptions = projectIssues.filter(
		(item) => !descendants.has(item.id),
	);
	const parent = projectIssues.find((item) => item.id === issue.parentId);
	const properties = (
		<IssueProperties
			issue={issue}
			workspaceId={workspaceId}
			states={states}
			members={members}
			canWrite={canWrite}
			canManage={canManage}
			parentOptions={parentOptions}
			modules={modules}
			cycles={cycles}
			labels={labels}
			releases={releases}
			customFields={customFields}
			timeTracking={timeTracking}
			onUpdate={(changes) => gate(issue, changes, update)}
		/>
	);

	return (
		<div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
			<ProjectHeader workspaceId={workspaceId} projectId={issue.projectId} />

			<div className="flex h-10 w-full shrink-0 items-center border-b px-4 pointer-coarse:h-12 sm:px-5">
				<Breadcrumb>
					<BreadcrumbList>
						<BreadcrumbItem>
							<BreadcrumbLink
								render={
									<Link
										to="/$id/projects/$projectId"
										params={{ id: workspaceId, projectId: issue.projectId }}
										search={recallBoardSearch(issue.projectId)}
										className="flex items-center gap-1"
									/>
								}
							>
								<HugeiconsIcon icon={Layers02Icon} className="size-4" />
								Work Items
							</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						{issue.parentId && (
							<>
								<BreadcrumbItem>
									<BreadcrumbLink
										render={
											<Link
												to="/$id/browse/$issueId"
												params={{ id: workspaceId, issueId: issue.parentId }}
												title={parent?.title}
											/>
										}
									>
										{issue.parentId}
									</BreadcrumbLink>
								</BreadcrumbItem>
								<BreadcrumbSeparator />
							</>
						)}
						<BreadcrumbItem>
							<BreadcrumbPage>{issue.id}</BreadcrumbPage>
						</BreadcrumbItem>
					</BreadcrumbList>
				</Breadcrumb>
			</div>
			{isArchived && <ArchivedBanner className="mx-4 mt-3 sm:mx-5" />}
			<WorkItemKeyLinksProvider>
				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
					<div className="relative min-w-0 flex-1 space-y-6 px-4 py-5 sm:px-9 lg:overflow-y-auto">
						<div className="space-y-3">
							<div className="flex items-center gap-1.5 text-sm font-medium text-foreground/60">
								<IssueTypeIcon type={issue.type} />
								{issue.id}
								<CopyItemMenu
									workspaceId={workspaceId}
									issueId={issue.id}
									title={issue.title}
								/>
								{!isPublic && (
									<WatchersMenu issueId={issue.id} members={members} />
								)}
							</div>
							<h1 className="text-xl font-semibold [overflow-wrap:anywhere]">
								{canWrite ? (
									<EditableText
										key={`${issue.id}-title`}
										label="Title"
										value={issue.title}
										singleLine
										required
										className="-ml-1 text-xl font-semibold md:text-xl"
										onSave={(title, revert) =>
											update({ title }, { onError: revert })
										}
									/>
								) : (
									issue.title
								)}
							</h1>
							<IssueDescription
								key={`${issue.id}-description`}
								issueId={issue.id}
								value={issue.description}
								canWrite={canWrite}
								mentions={{ members, currentUserId: user?.id }}
								onSave={(description, base) =>
									updateAsync({ description, baseDescription: base })
								}
							/>
						</div>
						<IssueApprovals
							issueId={issue.id}
							stateId={issue.state}
							userId={user?.id}
						/>
						<SubItems
							issue={issue}
							workspaceId={workspaceId}
							issues={projectIssues}
							states={states}
							canWrite={canWrite}
						/>
						{!wide && <div className="border-b">{properties}</div>}
						<IssueRelations
							key={`${issue.id}-relations`}
							issueId={issue.id}
							workspaceId={workspaceId}
							canWrite={canWrite}
						/>
						<IssueLinks
							key={`${issue.id}-links`}
							issueId={issue.id}
							canWrite={canWrite}
						/>
						<IssueAttachments
							issueId={issue.id}
							userId={user?.id}
							canWrite={canWrite}
							canManage={canManage}
						/>
						<IssueActivity
							key={issue.id}
							issueId={issue.id}
							userId={user?.id}
							states={states}
							members={members}
							canManage={canManage}
							canWrite={canWrite}
							readOnly={!canComment}
							join={canJoin ? { onJoin: () => join(), isJoining } : undefined}
							targetCommentId={targetCommentId}
							timeTracking={timeTracking}
						/>
					</div>
					{wide && (
						<aside className="relative w-80 shrink-0 overflow-y-auto border-l xl:w-96">
							{properties}
						</aside>
					)}
				</div>
			</WorkItemKeyLinksProvider>
		</div>
	);
}
