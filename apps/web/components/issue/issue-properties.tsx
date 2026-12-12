import {
	Cancel01Icon,
	Copy01Icon,
	Delete02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { CustomFieldValue, ProjectMember, tables } from "@smelp/db";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	createSelectController,
	type SelectController,
} from "@ui-sdk/react/select";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useDebouncedSave } from "#/hooks/use-debounced-save";
import { useItemFieldShortcuts } from "#/hooks/use-item-shortcuts";
import { currentUserQueryOptions } from "#/lib/auth";
import type { CustomField } from "#/lib/data/custom-field";
import { invalidateCycles } from "#/lib/data/cycle";
import {
	deleteIssue,
	duplicateIssue,
	invalidateRestored,
	restoreIssue,
} from "#/lib/data/issue";
import { type Label, useSetIssueLabels } from "#/lib/data/label";
import { moduleQueryKeys } from "#/lib/data/module";
import type { Release } from "#/lib/data/release";
import { useMoveBlocker } from "#/lib/data/state-move-permission";
import { useAllowedStates } from "#/lib/data/state-transitions";
import { isOverdue, localDay } from "#/lib/due-date";
import { toastError } from "#/lib/errors";
import { type IssuePriority, isIssuePriority } from "#/lib/issue-priorities";
import { type IssueType, isIssueType } from "#/lib/issue-types";
import { cn, formatDate, formatRelativeTime } from "#/lib/utils";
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
import { Input } from "../ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectItemIcon,
	SelectTrigger,
	SelectValueWithIcon,
} from "../ui/select";
import { toast } from "../ui/toast";
import { AssigneeSelect } from "./assignee-select";
import { CustomFieldsGroup } from "./custom-field-control";
import { IssueDevelopment } from "./issue-development";
import { ISSUE_PRIORITY_ITEMS } from "./issue-priority-icon";
import { ISSUE_TYPE_ITEMS } from "./issue-type-icon";
import { LabelSelect } from "./label-select";
import { MoveBlockedHint } from "./move-blocked-hint";
import { MoveItemDialog } from "./move-item-dialog";
import { type ParentOption, ParentSelect } from "./parent-select";
import {
	PropertyGroup,
	PropertyRow,
	QUIET_TRIGGER,
	REVEAL_ON_ROW_HOVER,
} from "./property-group";
import { ReleaseSelect } from "./release-select";
import { ResolutionProperty, useResolutionPrompt } from "./resolution";
import { StateDot } from "./state-dot";
import { TimeProperty } from "./work-log";

const NO_MODULE = "none";
const NO_CYCLE = "none";

// Inputs that read as text until you point at them, like the selects.
const QUIET_INPUT =
	"h-8 border-transparent bg-transparent px-2 shadow-none hover:bg-accent disabled:opacity-100 dark:bg-transparent";

type IssueDetail = tables["issue"] & {
	labelIds: string[];
	customFields: Record<string, CustomFieldValue>;
	fixReleaseIds: string[];
	affectsReleaseIds: string[];
	createdByName: string | null;
	updatedByName: string | null;
};

function PropertySelect({
	label,
	value,
	items,
	empty,
	disabled,
	controller,
	onChange,
}: {
	label: string;
	value: string;
	items: {
		label: string;
		value: string;
		icon?: ReactNode;
		/** Why this value can't be chosen, shown next to it. */
		blocked?: { hint: string; reason: string } | null;
	}[];
	/** The value means "not set", so it shows muted. */
	empty?: boolean;
	disabled: boolean;
	controller?: SelectController<string>;
	onChange: (value: string) => void;
}) {
	return (
		<PropertyRow label={label}>
			<Select
				items={items}
				value={value}
				disabled={disabled}
				onValueChange={(next) => next != null && onChange(next)}
				controller={controller}
			>
				<SelectTrigger
					aria-label={label}
					className={cn(QUIET_TRIGGER, "h-8", empty && "text-muted-foreground")}
				>
					<SelectValueWithIcon
						icon={items.find((item) => item.value === value)?.icon}
					/>
				</SelectTrigger>
				<SelectContent>
					{items.map((item) => (
						<SelectItem
							key={item.value}
							value={item.value}
							disabled={Boolean(item.blocked)}
							title={item.blocked?.reason}
						>
							{item.icon && <SelectItemIcon>{item.icon}</SelectItemIcon>}
							{item.label}
							{item.blocked && <MoveBlockedHint hint={item.blocked.hint} />}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</PropertyRow>
	);
}

export function DueDateProperty({
	dueDate,
	overdue,
	disabled,
	onChange,
}: {
	dueDate: string | null;
	overdue: boolean;
	disabled: boolean;
	onChange: (dueDate: string | null) => void;
}) {
	const ref = useRef<HTMLInputElement>(null);
	// Debounced because a date input changes with every digit typed, and
	// flushed on unmount so leaving right after picking a date keeps it.
	const { schedule, flush, cancel } = useDebouncedSave(
		(next: string | null) => {
			if (next !== dueDate) onChange(next);
		},
	);

	useEffect(() => {
		if (ref.current && document.activeElement !== ref.current) {
			ref.current.value = dueDate ?? "";
		}
	}, [dueDate]);

	return (
		<PropertyRow label="Due date">
			<Input
				ref={ref}
				type="date"
				aria-label="Due date"
				defaultValue={dueDate ?? ""}
				disabled={disabled}
				className={cn(
					QUIET_INPUT,
					"w-auto min-w-0 [&::-webkit-calendar-picker-indicator]:opacity-0 hover:[&::-webkit-calendar-picker-indicator]:opacity-60 focus-visible:[&::-webkit-calendar-picker-indicator]:opacity-60",
					!dueDate && "text-muted-foreground",
					overdue && "font-medium text-destructive",
				)}
				onChange={(event) => {
					const input = event.currentTarget;
					// A half-typed date reads as empty; wait for the rest of it.
					if (input.validity.badInput) cancel();
					else schedule(input.value || null);
				}}
				onBlur={(event) => {
					flush();
					if (event.currentTarget.validity.badInput) {
						event.currentTarget.value = dueDate ?? "";
					}
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter") event.currentTarget.blur();
				}}
			/>
			{overdue && (
				<span className="shrink-0 rounded-sm bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive">
					Overdue
				</span>
			)}
			{dueDate && !disabled && (
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Clear due date"
					className={cn("ml-auto text-muted-foreground", REVEAL_ON_ROW_HOVER)}
					onClick={() => onChange(null)}
				>
					<HugeiconsIcon icon={Cancel01Icon} />
				</Button>
			)}
		</PropertyRow>
	);
}

function EstimateProperty({
	estimate,
	disabled,
	onChange,
}: {
	estimate: number | null;
	disabled: boolean;
	onChange: (estimate: number | null) => void;
}) {
	return (
		<PropertyRow label="Estimate">
			<Input
				key={estimate ?? ""}
				type="number"
				inputMode="decimal"
				min={0}
				max={1000}
				step="any"
				aria-label="Estimate"
				placeholder="No estimate"
				defaultValue={estimate === null ? "" : String(estimate)}
				disabled={disabled}
				className={cn(
					QUIET_INPUT,
					"field-sizing-content w-auto min-w-7 placeholder:text-muted-foreground [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
				)}
				onBlur={(event) => {
					const input = event.currentTarget;
					const text = input.value.trim();
					const next = text === "" ? null : Number(text);
					if (next !== null && !(next >= 0 && next <= 1000)) {
						input.value = estimate === null ? "" : String(estimate);
						return;
					}
					if (next !== estimate) onChange(next);
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter") event.currentTarget.blur();
				}}
			/>
			{estimate !== null && (
				<span className="text-muted-foreground">
					{estimate === 1 ? "point" : "points"}
				</span>
			)}
		</PropertyRow>
	);
}

function Authorship({
	label,
	name,
	time,
}: {
	label: string;
	name: string | null;
	time: number;
}) {
	return (
		<p>
			{label}
			{name && (
				<>
					{" by "}
					<span className="font-medium text-foreground/80">{name}</span>
				</>
			)}{" "}
			<time dateTime={new Date(time).toISOString()} title={formatDate(time)}>
				{formatRelativeTime(time)}
			</time>
		</p>
	);
}

export function IssueProperties({
	issue,
	workspaceId,
	states,
	members,
	canWrite,
	canManage,
	parentOptions,
	modules,
	cycles,
	labels,
	releases,
	customFields,
	timeTracking = false,
	onUpdate,
}: {
	issue: IssueDetail;
	workspaceId: string;
	states: tables["state"][];
	members: ProjectMember[];
	canWrite: boolean;
	canManage: boolean;
	/** Work items this one may sit under: same project, never itself or its own sub-items. */
	parentOptions: ParentOption[];
	modules: { id: string; name: string }[];
	/** The project's cycles, for the Cycle selector. */
	cycles: { id: string; name: string }[];
	labels: Label[];
	/** The project's releases, in their list order. */
	releases: Release[];
	/** The project's custom fields, in their list order. */
	customFields: CustomField[];
	/** The project tracks time, so the item shows its logged time. */
	timeTracking?: boolean;
	onUpdate: (changes: {
		type?: IssueType;
		priority?: IssuePriority;
		state?: string;
		assignee?: string | null;
		parentId?: string | null;
		moduleId?: string | null;
		cycleId?: string | null;
		dueDate?: string | null;
		estimate?: number | null;
		customFields?: Record<string, CustomFieldValue | null>;
		fixReleaseIds?: string[];
		affectsReleaseIds?: string[];
		resolutionId?: string;
	}) => void;
}) {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const { mutate: setLabels } = useSetIssueLabels({
		issueId: issue.id,
		projectId: issue.projectId,
	});

	const { data: user } = useSuspenseQuery(currentUserQueryOptions);
	const moveBlocked = useMoveBlocker(issue.projectId);
	// Only the states the project lets the item move to, and its own.
	const allowedStates = useAllowedStates(states, issue.state);
	// Opened by a shortcut, a picker hands focus back to where it was rather
	// than to its trigger, where typing the next shortcut would pick an option.
	// With nothing focused, that's the panel itself.
	const panelRef = useRef<HTMLDivElement>(null);
	const openByKey = (picker: { open: () => unknown }) => () => {
		if (document.activeElement === document.body) {
			panelRef.current?.focus({ preventScroll: true });
		}
		picker.open();
	};
	const [pickers] = useState(() => ({
		state: createSelectController(),
		assignee: createSelectController(),
		priority: createSelectController(),
		labels: createSelectController<string, true>(),
	}));
	const resolutionPrompt = useResolutionPrompt({
		issue,
		states,
		onChange: onUpdate,
	});
	// Only a member of the project can be its assignee.
	const me =
		user && members.some((member) => member.userId === user.id)
			? user.id
			: null;
	useItemFieldShortcuts({
		enabled: canWrite,
		target: () => issue.id,
		onState: openByKey(pickers.state),
		onAssignee: openByKey(pickers.assignee),
		onPriority: openByKey(pickers.priority),
		onLabels: labels.length > 0 ? openByKey(pickers.labels) : undefined,
		onAssignToMe: me
			? () => {
					if (issue.assignee !== me) onUpdate({ assignee: me });
				}
			: undefined,
	});

	const { mutateAsync: remove } = useMutation({
		mutationFn: deleteIssue,
		onSuccess: async () => {
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: ["issues", issue.projectId],
				}),
				...moduleQueryKeys(issue.projectId).map((queryKey) =>
					queryClient.invalidateQueries({ queryKey }),
				),
				queryClient.invalidateQueries({ queryKey: ["my-issues"] }),
				invalidateCycles(queryClient, issue.projectId),
			]);
			toast({
				type: "success",
				description: `Moved ${issue.id} to the trash.`,
				action: {
					label: "Undo",
					onAction: () => {
						restoreIssue({ id: issue.id })
							.then(() =>
								invalidateRestored(queryClient, {
									projectId: issue.projectId,
									issueIds: [issue.id],
								}),
							)
							.catch((error) => toastError(error));
					},
				},
			});
			navigate({
				to: "/$id/projects/$projectId",
				params: { id: workspaceId, projectId: issue.projectId },
			});
		},
		onError: (e) => {
			toastError(e);
		},
	});

	const { mutate: duplicate, isPending: duplicating } = useMutation({
		mutationFn: duplicateIssue,
		onSuccess: async (copy) => {
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: ["issues", issue.projectId],
				}),
				...moduleQueryKeys(issue.projectId).map((queryKey) =>
					queryClient.invalidateQueries({ queryKey }),
				),
			]);
			toast({
				type: "success",
				description: `Duplicated ${issue.id} as ${copy.id}.`,
			});
			navigate({
				to: "/$id/browse/$issueId",
				params: { id: workspaceId, issueId: copy.id },
			});
		},
		onError: (e) => {
			toastError(e);
		},
	});

	return (
		<div ref={panelRef} tabIndex={-1} className="flex flex-col outline-none">
			<PropertyGroup title="Status">
				<PropertySelect
					label="State"
					value={issue.state}
					disabled={!canWrite}
					controller={pickers.state}
					onChange={resolutionPrompt.changeState}
					items={allowedStates.map((state) => ({
						label: state.name,
						value: state.id,
						icon: <StateDot color={state.color} />,
						blocked:
							state.id === issue.state
								? null
								: moveBlocked(state, issue.assignee),
					}))}
				/>
				<ResolutionProperty
					issue={issue}
					states={states}
					disabled={!canWrite}
					onChange={(resolutionId) => onUpdate({ resolutionId })}
				/>
				<PropertyRow label="Assignee">
					<AssigneeSelect
						value={issue.assignee}
						members={members}
						disabled={!canWrite}
						offerSelf={canWrite}
						className={cn(
							QUIET_TRIGGER,
							"h-8 flex-1",
							!issue.assignee && "text-muted-foreground",
						)}
						selfClassName={cn(
							"text-muted-foreground hover:text-foreground",
							REVEAL_ON_ROW_HOVER,
						)}
						controller={pickers.assignee}
						onChange={(assignee) => onUpdate({ assignee })}
					/>
				</PropertyRow>
				<PropertySelect
					label="Priority"
					value={issue.priority}
					empty={issue.priority === "none"}
					disabled={!canWrite}
					controller={pickers.priority}
					onChange={(priority) =>
						isIssuePriority(priority) && onUpdate({ priority })
					}
					items={ISSUE_PRIORITY_ITEMS}
				/>
				<PropertySelect
					label="Type"
					value={issue.type}
					disabled={!canWrite}
					onChange={(type) => isIssueType(type) && onUpdate({ type })}
					items={ISSUE_TYPE_ITEMS}
				/>
			</PropertyGroup>

			<PropertyGroup title="Planning">
				<PropertySelect
					label="Cycle"
					value={issue.cycleId ?? NO_CYCLE}
					empty={!issue.cycleId}
					disabled={!canWrite}
					onChange={(cycleId) =>
						onUpdate({ cycleId: cycleId === NO_CYCLE ? null : cycleId })
					}
					items={[
						{ label: "No cycle", value: NO_CYCLE },
						...cycles.map((cycle) => ({ label: cycle.name, value: cycle.id })),
					]}
				/>
				<PropertySelect
					label="Module"
					value={issue.moduleId ?? NO_MODULE}
					empty={!issue.moduleId}
					disabled={!canWrite}
					onChange={(moduleId) =>
						onUpdate({ moduleId: moduleId === NO_MODULE ? null : moduleId })
					}
					items={[
						{ label: "No module", value: NO_MODULE },
						...modules.map((item) => ({ label: item.name, value: item.id })),
					]}
				/>
				<DueDateProperty
					dueDate={issue.dueDate}
					overdue={isOverdue(
						issue.dueDate,
						states.find((state) => state.id === issue.state)?.group,
						localDay(),
					)}
					disabled={!canWrite}
					onChange={(dueDate) => onUpdate({ dueDate })}
				/>
				<EstimateProperty
					estimate={issue.estimate}
					disabled={!canWrite}
					onChange={(estimate) => onUpdate({ estimate })}
				/>
				{timeTracking && (
					<TimeProperty issueId={issue.id} canWrite={canWrite} />
				)}
				{/* A project that doesn't use releases isn't shown empty pickers. */}
				{(releases.length > 0 || issue.fixReleaseIds.length > 0) && (
					<PropertyRow label="Fix release">
						<ReleaseSelect
							label="Fix release"
							value={issue.fixReleaseIds}
							releases={releases}
							disabled={!canWrite}
							className={QUIET_TRIGGER}
							onChange={(fixReleaseIds) => onUpdate({ fixReleaseIds })}
						/>
					</PropertyRow>
				)}
				{issue.type === "bug" &&
					(releases.length > 0 || issue.affectsReleaseIds.length > 0) && (
						<PropertyRow label="Affects release">
							<ReleaseSelect
								label="Affects release"
								value={issue.affectsReleaseIds}
								releases={releases}
								disabled={!canWrite}
								className={QUIET_TRIGGER}
								onChange={(affectsReleaseIds) =>
									onUpdate({ affectsReleaseIds })
								}
							/>
						</PropertyRow>
					)}
			</PropertyGroup>

			<PropertyGroup title="Organization">
				<PropertyRow label="Parent">
					<ParentSelect
						value={issue.parentId}
						options={parentOptions}
						disabled={!canWrite}
						className={cn(
							QUIET_TRIGGER,
							"h-8",
							!issue.parentId && "text-muted-foreground",
						)}
						onChange={(parentId) => onUpdate({ parentId })}
					/>
				</PropertyRow>
				<PropertyRow label="Labels">
					{labels.length > 0 ? (
						<LabelSelect
							value={issue.labelIds}
							labels={labels}
							disabled={!canWrite}
							className={QUIET_TRIGGER}
							controller={pickers.labels}
							onChange={(labelIds) => setLabels(labelIds)}
						/>
					) : (
						<span className="px-2 text-muted-foreground">
							No labels yet
							{canManage && canWrite && (
								<>
									{" · "}
									<Link
										to="/$id/settings/projects/$projectId/labels"
										params={{ id: workspaceId, projectId: issue.projectId }}
										className="text-foreground/80 underline-offset-4 hover:text-foreground hover:underline"
									>
										Create one
									</Link>
								</>
							)}
						</span>
					)}
				</PropertyRow>
			</PropertyGroup>

			<CustomFieldsGroup
				fields={customFields}
				values={issue.customFields}
				members={members}
				disabled={!canWrite}
				onChange={(fieldId, value) =>
					onUpdate({ customFields: { [fieldId]: value } })
				}
			/>

			<IssueDevelopment issueId={issue.id} />

			<footer className="flex items-end justify-between gap-3 border-t py-3.5 text-xs text-muted-foreground lg:px-4">
				<div className="min-w-0 space-y-0.5">
					<Authorship
						label="Created"
						name={issue.createdByName}
						time={issue.createdAt}
					/>
					<Authorship
						label="Updated"
						name={issue.updatedByName}
						time={issue.updatedAt}
					/>
				</div>
				{canWrite && (
					<div className="flex shrink-0 items-center gap-1">
						<Button
							variant="ghost"
							size="xs"
							className="text-muted-foreground"
							disabled={duplicating}
							onClick={() => duplicate({ id: issue.id })}
						>
							<HugeiconsIcon icon={Copy01Icon} />
							Duplicate<span className="sr-only"> work item</span>
						</Button>
						<MoveItemDialog workspaceId={workspaceId} issue={issue} />
						<AlertDialog pendingAnnouncement="Deleting work item">
							<AlertDialogTrigger
								render={
									<Button
										variant="ghost"
										size="xs"
										className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
									/>
								}
							>
								<HugeiconsIcon icon={Delete02Icon} />
								Delete<span className="sr-only"> work item</span>
							</AlertDialogTrigger>
							<AlertDialogContent>
								<AlertDialogHeader>
									<AlertDialogTitle>Delete {issue.id}?</AlertDialogTitle>
									<AlertDialogDescription>
										It goes to the project's trash with its comments and files.
										You can restore it from there for 30 days.
									</AlertDialogDescription>
								</AlertDialogHeader>
								<AlertDialogFooter>
									<AlertDialogCancel>Cancel</AlertDialogCancel>
									<AlertDialogAction
										variant="destructive"
										// onError already reports the failure.
										action={() => remove({ id: issue.id }).catch(() => {})}
									>
										Delete work item
									</AlertDialogAction>
								</AlertDialogFooter>
							</AlertDialogContent>
						</AlertDialog>
					</div>
				)}
			</footer>
		</div>
	);
}
