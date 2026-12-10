import { Cancel01Icon, Delete02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProjectMember, tables } from "@smelp/db";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
	type BulkChange,
	bulkDeleteIssues,
	bulkRestoreIssues,
	bulkUpdateIssues,
	invalidateItemChange,
	invalidateRestored,
	issuesQueryOptions,
} from "#/lib/data/issue";
import type { Label } from "#/lib/data/label";
import { useStateChoices } from "#/lib/data/state-choices";
import { toastError } from "#/lib/errors";
import { ISSUE_PRIORITIES, ISSUE_PRIORITY_INFO } from "#/lib/issue-priorities";
import { IssuePriorityIcon } from "../issue/issue-priority-icon";
import { MoveBlockedHint } from "../issue/move-blocked-hint";
import { StateDot } from "../issue/state-dot";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { toast } from "../ui/toast";
import {
	type PreparedBulkMove,
	usePrepareMove,
} from "../workflow/use-prepare-move";

type Named = { id: string; name: string };
type Option = {
	value: string;
	label: string;
	icon?: ReactNode;
	/** Why the option can't be picked, when it can't. */
	blocked?: { hint: string; reason: string } | null;
};

const NONE = "__none__";

const items = (count: number) =>
	count === 1 ? "1 work item" : `${count} work items`;

function ActionMenu({
	label,
	options,
	onPick,
}: {
	label: string;
	options: Option[];
	onPick: (value: string) => void;
}) {
	return (
		<DropdownMenu onAction={(value) => onPick(String(value))}>
			<DropdownMenuTrigger
				render={<Button variant="ghost" size="sm" disabled={!options.length} />}
			>
				{label}
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				side="top"
				className="max-h-72 min-w-44 overflow-y-auto"
			>
				{options.map((option) => (
					<DropdownMenuItem
						key={option.value}
						value={option.value}
						disabled={Boolean(option.blocked)}
						title={option.blocked?.reason}
					>
						{option.icon}
						{option.label}
						{option.blocked && <MoveBlockedHint hint={option.blocked.hint} />}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

const nullable = (value: string) => (value === NONE ? null : value);

// Changes or deletes the picked rows of the project's list in one request each,
// so they all change together or not at all.
export function BulkActionBar({
	projectId,
	selected,
	shownCount,
	onSelectAll,
	onClear,
	states,
	members,
	labels,
	cycles,
	modules,
}: {
	projectId: string;
	selected: string[];
	shownCount: number;
	onSelectAll: () => void;
	onClear: () => void;
	states: tables["state"][];
	members: ProjectMember[];
	labels: Label[];
	cycles: Named[];
	modules: Named[];
}) {
	const queryClient = useQueryClient();
	const refresh = () =>
		Promise.all([
			queryClient.invalidateQueries({
				queryKey: issuesQueryOptions({ projectId }).queryKey,
			}),
			invalidateItemChange(queryClient, { projectId }),
		]);

	const prepare = usePrepareMove(projectId);
	const update = useMutation({
		mutationFn: async ({ fill, ...change }: PreparedBulkMove) => {
			await fill?.();
			return bulkUpdateIssues({ projectId, ids: selected, ...change });
		},
		onSuccess: ({ updated }) =>
			toast({ type: "success", description: `Updated ${items(updated)}.` }),
		onError: (error) =>
			toastError(error, "Couldn't change the work items. Please try again."),
		onSettled: refresh,
	});
	const remove = useMutation({
		mutationFn: (ids: string[]) => bulkDeleteIssues({ projectId, ids }),
		onSuccess: ({ deleted }, ids) => {
			onClear();
			toast({
				type: "success",
				description: `Moved ${items(deleted)} to the trash.`,
				action: {
					label: "Undo",
					onAction: () => {
						bulkRestoreIssues({ projectId, ids })
							.then(() =>
								invalidateRestored(queryClient, { projectId, issueIds: ids }),
							)
							.catch((error) => toastError(error));
					},
				},
			});
		},
		onError: (error) =>
			toastError(error, "Couldn't delete the work items. Please try again."),
		onSettled: refresh,
	});
	const change = (next: BulkChange) => update.mutate(next);
	const labelOptions = labels.map((label) => ({
		value: label.id,
		label: label.name,
		icon: (
			<span
				aria-hidden
				className="size-2.5 shrink-0 rounded-full"
				style={{ backgroundColor: label.color }}
			/>
		),
	}));
	const count = selected.length;
	// Only the states every selected item may move to, and those the person may
	// not move them all into disabled. The page has the items.
	const { data: issues = [] } = useQuery(issuesQueryOptions({ projectId }));
	const choices = useStateChoices(projectId);
	const picked = new Set(selected);
	const stateOptions = choices(
		states,
		issues.filter((issue) => picked.has(issue.id)),
	);

	return (
		<section
			aria-label="Change the selected work items"
			aria-busy={update.isPending || remove.isPending}
			className="absolute inset-x-4 bottom-4 z-20 mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-wrap items-center gap-1 rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-lg"
		>
			<span aria-live="polite" className="px-2 text-sm font-medium">
				{count} selected
			</span>
			{count < shownCount && (
				<Button variant="ghost" size="sm" onClick={onSelectAll}>
					Select all {shownCount}
				</Button>
			)}
			<ActionMenu
				label="State"
				options={stateOptions.map(({ state, block }) => ({
					value: state.id,
					label: state.name,
					icon: <StateDot color={state.color} />,
					blocked: block,
				}))}
				onPick={(state) =>
					void prepare
						.moveMany(selected, state)
						.then((move) => move && update.mutate(move))
				}
			/>
			<ActionMenu
				label="Assignee"
				options={[
					{ value: NONE, label: "Unassigned" },
					...members.map((member) => ({
						value: member.userId,
						label: member.displayName,
					})),
				]}
				onPick={(value) => change({ assignee: nullable(value) })}
			/>
			<ActionMenu
				label="Priority"
				options={ISSUE_PRIORITIES.map((priority) => ({
					value: priority,
					label: ISSUE_PRIORITY_INFO[priority].label,
					icon: <IssuePriorityIcon priority={priority} />,
				}))}
				onPick={(value) =>
					change({ priority: value as (typeof ISSUE_PRIORITIES)[number] })
				}
			/>
			<ActionMenu
				label="Add label"
				options={labelOptions}
				onPick={(id) => change({ addLabelIds: [id] })}
			/>
			<ActionMenu
				label="Remove label"
				options={labelOptions}
				onPick={(id) => change({ removeLabelIds: [id] })}
			/>
			<ActionMenu
				label="Cycle"
				options={[
					{ value: NONE, label: "No cycle" },
					...cycles.map((cycle) => ({ value: cycle.id, label: cycle.name })),
				]}
				onPick={(value) => change({ cycleId: nullable(value) })}
			/>
			<ActionMenu
				label="Module"
				options={[
					{ value: NONE, label: "No module" },
					...modules.map((mod) => ({ value: mod.id, label: mod.name })),
				]}
				onPick={(value) => change({ moduleId: nullable(value) })}
			/>
			<AlertDialog pendingAnnouncement="Deleting work items">
				<AlertDialogTrigger
					render={
						<Button
							variant="ghost"
							size="sm"
							className="text-destructive hover:text-destructive"
						/>
					}
				>
					<HugeiconsIcon icon={Delete02Icon} aria-hidden />
					Delete
				</AlertDialogTrigger>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete {items(count)}?</AlertDialogTitle>
						<AlertDialogDescription>
							They go to the project's trash with their comments and files, and
							can be restored from there for 30 days. Their sub-items stay, as
							top-level items.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							// onError already reports the failure.
							action={() => remove.mutateAsync(selected).catch(() => {})}
						>
							Delete
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label="Clear the selection"
				title="Clear the selection"
				onClick={onClear}
			>
				<HugeiconsIcon icon={Cancel01Icon} aria-hidden />
			</Button>
		</section>
	);
}
