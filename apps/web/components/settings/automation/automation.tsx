import {
	useInfiniteQuery,
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ConfirmButton } from "#/components/confirm-button";
import { Button } from "#/components/ui/button";
import { Switch } from "#/components/ui/switch";
import {
	type AutomationRule,
	type AutomationRun,
	automationRulesQueryOptions,
	automationRunsQueryOptions,
	createAutomationRule,
	deleteAutomationRule,
	setAutomationRuleEnabled,
	updateAutomationRule,
} from "#/lib/data/automation";
import { toastError } from "#/lib/errors";
import { cn, formatRelativeTime } from "#/lib/utils";
import {
	CONDITIONS,
	describeAction,
	describeTrigger,
	type RuleContext,
} from "./registry";
import { type RuleDraft, RuleEditor } from "./rule-editor";

type StartingPoint = {
	name: string;
	description: string;
	build: (context: RuleContext, viewerId: string | undefined) => RuleDraft;
};

const firstInGroup = (context: RuleContext, group: string) =>
	context.states.find((state) => state.group === group)?.id ?? null;

const labelNamed = (context: RuleContext, names: string[]) =>
	names
		.map(
			(name) =>
				context.labels.find((label) => label.name.toLowerCase() === name)?.id,
		)
		.find((id) => id !== undefined);

export const STARTING_POINTS: StartingPoint[] = [
	{
		name: "Assign on state change",
		description: "When an item starts, assign it to someone.",
		build: (context, viewerId) => ({
			name: "Assign on state change",
			trigger: {
				type: "state_changed",
				fromStateId: null,
				toStateId: firstInGroup(context, "started"),
			},
			conditions: {},
			actions: [
				{
					type: "set_assignee",
					userId:
						context.members.find((member) => member.userId === viewerId)
							?.userId ??
						context.members[0]?.userId ??
						null,
				},
			],
		}),
	},
	{
		name: "Label urgent bugs",
		description: "When an urgent bug comes in, label it.",
		build: (context) => ({
			name: "Label urgent bugs",
			trigger: { type: "item_created" },
			conditions: { query: "type:bug priority:urgent" },
			actions: [
				{
					type: "add_label",
					labelId:
						labelNamed(context, ["urgent", "hot", "bug"]) ??
						context.labels[0]?.id ??
						"",
				},
			],
		}),
	},
	{
		name: "Comment when moved to Done",
		description: "When an item is done, leave a comment on it.",
		build: (context) => ({
			name: "Comment when moved to Done",
			trigger: {
				type: "state_changed",
				fromStateId: null,
				toStateId: firstInGroup(context, "completed"),
			},
			conditions: {},
			actions: [
				{
					type: "add_comment",
					body: "Moved to Done. Reopen it if something is still missing.",
				},
			],
		}),
	},
	{
		name: "Complete the parent when all sub-items are done",
		description: "When the last sub-item is done, complete its parent.",
		build: (context) => ({
			name: "Complete the parent",
			trigger: { type: "sub_item_state_changed" },
			conditions: { relations: [{ type: "all_sub_items_completed" }] },
			actions: [
				{
					type: "set_state",
					stateId: firstInGroup(context, "completed") ?? "",
				},
			],
		}),
	},
	{
		name: "Start the parent when a sub-item starts",
		description: "When a sub-item starts, start its parent too.",
		build: (context) => {
			const started = firstInGroup(context, "started");
			return {
				name: "Start the parent",
				trigger: { type: "state_changed", toStateId: started },
				conditions: {},
				actions: [
					{ type: "set_state", stateId: started ?? "", target: "parent" },
				],
			};
		},
	},
];

const BLANK: RuleDraft = {
	name: "",
	trigger: { type: "item_created" },
	conditions: {},
	actions: [{ type: "add_comment", body: "" }],
};

const OUTCOME_LABEL: Record<AutomationRun["outcome"], string> = {
	success: "Succeeded",
	error: "Failed",
	skipped: "Skipped",
};

const outcomeClass = (outcome: AutomationRun["outcome"]) =>
	outcome === "error"
		? "text-destructive"
		: outcome === "skipped"
			? "text-amber-700 dark:text-amber-400"
			: "text-emerald-700 dark:text-emerald-400";

export function describeRule(
	rule: Pick<RuleDraft, "trigger" | "conditions" | "actions">,
	context: RuleContext,
) {
	const conditions = CONDITIONS.map((entry) =>
		entry.describe(rule.conditions),
	).filter((text) => text !== null);
	const when = `When ${describeTrigger(rule.trigger, context)}`;
	const condition =
		conditions.length > 0 ? `, if ${conditions.join(" and ")}` : "";
	const actions = rule.actions
		.map((action) => describeAction(action, context))
		.join(", then ");
	return `${when}${condition}: ${actions}.`;
}

export function Automation({
	projectId,
	workspaceId,
	context,
	viewerId,
	readOnly,
}: {
	projectId: string;
	workspaceId: string;
	context: RuleContext;
	viewerId: string | undefined;
	readOnly: boolean;
}) {
	const queryClient = useQueryClient();
	const options = automationRulesQueryOptions({ projectId });
	const { data: rules } = useSuspenseQuery(options);
	const [draft, setDraft] = useState<{ key: number; rule: RuleDraft } | null>(
		null,
	);

	const create = useMutation({
		mutationFn: createAutomationRule,
		onSuccess: async () => {
			setDraft(null);
			await queryClient.invalidateQueries({ queryKey: options.queryKey });
		},
		onError: (e) => toastError(e, "Couldn't add the rule."),
	});

	const start = (rule: RuleDraft) =>
		setDraft((current) => ({ key: (current?.key ?? 0) + 1, rule }));

	return (
		<div className="flex flex-col gap-6">
			{rules.length === 0 && (
				<p className="text-sm text-muted-foreground">No rules yet.</p>
			)}
			{rules.map((rule) => (
				<RuleCard
					key={rule.id}
					rule={rule}
					projectId={projectId}
					workspaceId={workspaceId}
					context={context}
					readOnly={readOnly}
				/>
			))}
			{!readOnly && (
				<section
					aria-labelledby="add-rule"
					className="flex flex-col gap-4 rounded-lg border p-4"
				>
					<h2 id="add-rule" className="text-sm font-medium">
						Add a rule
					</h2>
					{draft ? (
						<RuleEditor
							key={draft.key}
							initial={draft.rule}
							context={context}
							submitLabel="Add rule"
							pending={create.isPending}
							onSubmit={(rule) => create.mutate({ projectId, ...rule })}
							onCancel={() => setDraft(null)}
						/>
					) : (
						<div className="flex flex-col gap-3">
							<p className="text-sm text-muted-foreground">
								Start from one of these, or from nothing.
							</p>
							<ul
								aria-label="Starting points"
								className="grid gap-2 sm:grid-cols-3"
							>
								{STARTING_POINTS.map((point) => (
									<li key={point.name}>
										<Button
											variant="outline"
											className="h-full w-full flex-col items-start gap-1 p-3 text-left whitespace-normal"
											onClick={() => start(point.build(context, viewerId))}
										>
											<span className="text-sm font-medium">{point.name}</span>
											<span className="text-xs font-normal text-muted-foreground">
												{point.description}
											</span>
										</Button>
									</li>
								))}
							</ul>
							<Button
								variant="outline"
								className="self-start"
								onClick={() => start(BLANK)}
							>
								Blank rule
							</Button>
						</div>
					)}
				</section>
			)}
			<div className="space-y-2 text-sm text-muted-foreground">
				<p>
					Rules run right after the change that starts them. Their search sees
					what the admin who made them can see. What a rule changes shows in the
					timeline as “Automation” with the rule's name.
				</p>
				<p>
					Scheduled and due-date rules run at their hour in the server's time
					zone, on the items that match their search.
				</p>
				<p>
					A rule that names a state, label, person or webhook that's gone shows
					as broken and doesn't run until it's fixed.
				</p>
			</div>
		</div>
	);
}

function RuleCard({
	rule,
	projectId,
	workspaceId,
	context,
	readOnly,
}: {
	rule: AutomationRule;
	projectId: string;
	workspaceId: string;
	context: RuleContext;
	readOnly: boolean;
}) {
	const queryClient = useQueryClient();
	const listKey = automationRulesQueryOptions({ projectId }).queryKey;
	const [editing, setEditing] = useState(false);
	const [showLog, setShowLog] = useState(false);
	const refresh = () => queryClient.invalidateQueries({ queryKey: listKey });

	const update = useMutation({
		mutationFn: updateAutomationRule,
		onSuccess: async () => {
			setEditing(false);
			await refresh();
		},
		onError: (e) => toastError(e, "Couldn't save the rule."),
	});
	const toggle = useMutation({
		mutationFn: setAutomationRuleEnabled,
		onSuccess: refresh,
		onError: (e) => toastError(e, "Couldn't change the rule."),
	});
	const remove = useMutation({
		mutationFn: deleteAutomationRule,
		onSuccess: refresh,
		onError: (e) => toastError(e, "Couldn't delete the rule."),
	});

	const broken = rule.problems.length > 0;
	const { lastRun } = rule;

	return (
		<section
			aria-label={rule.name}
			className={cn(
				"flex flex-col gap-3 rounded-lg border p-4",
				broken && "border-destructive/60",
			)}
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<h2 className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium [overflow-wrap:anywhere]">
					{rule.name}
					{broken && (
						<span className="rounded bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive">
							Broken
						</span>
					)}
				</h2>
				<label className="flex items-center gap-2 text-sm">
					<Switch
						checked={rule.enabled}
						disabled={readOnly || toggle.isPending}
						onCheckedChange={(enabled) =>
							toggle.mutate({ id: rule.id, enabled })
						}
					/>
					Enabled
				</label>
			</div>
			{broken && (
				<div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
					<p className="font-medium">It doesn't run until it's fixed:</p>
					<ul className="list-disc pl-5">
						{rule.problems.map((problem) => (
							<li key={problem}>{problem}</li>
						))}
					</ul>
				</div>
			)}
			{editing ? (
				<RuleEditor
					initial={rule}
					context={context}
					submitLabel="Save"
					pending={update.isPending}
					onSubmit={(draft) => update.mutate({ id: rule.id, ...draft })}
					onCancel={() => setEditing(false)}
				/>
			) : (
				<p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
					{describeRule(rule, context)}
				</p>
			)}
			<p className="text-xs text-muted-foreground">
				{lastRun ? (
					<>
						Last run {formatRelativeTime(lastRun.createdAt)} on{" "}
						{lastRun.issueId}:{" "}
						<span className={outcomeClass(lastRun.outcome)}>
							{OUTCOME_LABEL[lastRun.outcome]}
						</span>
					</>
				) : (
					"Hasn't run yet."
				)}
			</p>
			<div className="flex flex-wrap gap-2">
				<Button
					variant="outline"
					aria-expanded={showLog}
					onClick={() => setShowLog((open) => !open)}
				>
					{showLog ? "Hide run log" : "Run log"}
				</Button>
				{!readOnly && !editing && (
					<Button variant="outline" onClick={() => setEditing(true)}>
						Edit
					</Button>
				)}
				{!readOnly && (
					<ConfirmButton
						buttonLabel="Delete"
						title={`Delete “${rule.name}”?`}
						description="It stops running, and its run log goes with it. What it already changed stays."
						confirmLabel="Delete"
						disabled={remove.isPending}
						onConfirm={() => remove.mutate({ id: rule.id })}
					/>
				)}
			</div>
			{showLog && (
				<RunLog
					projectId={projectId}
					ruleId={rule.id}
					workspaceId={workspaceId}
				/>
			)}
		</section>
	);
}

export function RunLog({
	projectId,
	ruleId,
	workspaceId,
}: {
	projectId: string;
	ruleId: string;
	workspaceId: string;
}) {
	const { data, isPending, isError, hasNextPage, fetchNextPage, isFetching } =
		useInfiniteQuery(automationRunsQueryOptions({ projectId, ruleId }));

	if (isPending) {
		return <p className="text-sm text-muted-foreground">Loading runs…</p>;
	}
	if (isError) {
		return (
			<p className="text-sm text-muted-foreground">Couldn't load the runs.</p>
		);
	}
	const runs = data.pages.flatMap((page) => page.items);
	if (runs.length === 0) {
		return <p className="text-sm text-muted-foreground">No runs yet.</p>;
	}
	return (
		<div className="flex flex-col gap-2">
			<ul aria-label="Run log" className="flex flex-col divide-y">
				{runs.map((run) => (
					<li key={run.id} className="flex flex-col gap-0.5 py-2">
						<p className="flex flex-wrap items-baseline gap-x-2 text-sm">
							<Link
								to="/$id/browse/$issueId"
								params={{ id: workspaceId, issueId: run.issueId }}
								className="font-medium underline-offset-2 hover:underline"
							>
								{run.issueId}
							</Link>
							<span className={outcomeClass(run.outcome)}>
								{OUTCOME_LABEL[run.outcome]}
							</span>
							<span className="text-muted-foreground">
								{formatRelativeTime(run.createdAt)}
							</span>
						</p>
						{run.error && (
							<p className="text-xs whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">
								{run.error}
							</p>
						)}
						{run.note && (
							<p className="text-xs whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">
								<span className="font-medium">Note:</span> {run.note}
							</p>
						)}
					</li>
				))}
			</ul>
			{hasNextPage && (
				<Button
					variant="outline"
					size="sm"
					className="self-start"
					disabled={isFetching}
					onClick={() => fetchNextPage()}
				>
					Show older runs
				</Button>
			)}
		</div>
	);
}
