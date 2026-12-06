import { Delete02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type {
	AutomationAction,
	AutomationConditions,
	AutomationRuleAction,
	AutomationTarget,
	AutomationTrigger,
} from "@smelp/db";
import { type ReactNode, useId, useState } from "react";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	ACTIONS,
	actionEntry,
	Choice,
	CONDITIONS,
	type RuleContext,
	SUBJECTS,
	TRIGGERS,
	triggerEntry,
} from "./registry";

const MAX_ACTIONS = 20;

export type RuleDraft = {
	name: string;
	trigger: AutomationTrigger;
	conditions: AutomationConditions;
	actions: AutomationRuleAction[];
};

type KeyedAction = { key: string; action: AutomationRuleAction };

const triggerOptions = Object.entries(TRIGGERS).map(([value, entry]) => ({
	value,
	label: entry.label,
}));
const actionOptions = Object.entries(ACTIONS).map(([value, entry]) => ({
	value,
	label: entry.label,
}));
const targetOptions = Object.entries(SUBJECTS).map(([value, subject]) => ({
	value,
	label: subject.label,
}));

const withTarget = (
	action: AutomationAction,
	target: AutomationTarget | undefined,
): AutomationRuleAction =>
	target && target !== "item" ? { ...action, target } : action;

const splitTarget = ({ target, ...action }: AutomationRuleAction) => ({
	action: action as AutomationAction,
	target,
});

function Step({
	number,
	title,
	hint,
	children,
}: {
	number: number;
	title: string;
	hint: string;
	children: ReactNode;
}) {
	const headingId = useId();
	return (
		<li
			aria-labelledby={headingId}
			className="flex flex-col gap-3 rounded-md border bg-muted/30 p-3"
		>
			<div className="flex items-baseline gap-2">
				<span
					aria-hidden
					className="flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-medium text-background"
				>
					{number}
				</span>
				<h3 id={headingId} className="text-sm font-medium">
					{title}
				</h3>
				<span className="text-xs text-muted-foreground">{hint}</span>
			</div>
			{children}
		</li>
	);
}

export function RuleEditor({
	initial,
	context,
	submitLabel,
	pending,
	onSubmit,
	onCancel,
}: {
	initial: RuleDraft;
	context: RuleContext;
	submitLabel: string;
	pending: boolean;
	onSubmit: (draft: RuleDraft) => void;
	onCancel: () => void;
}) {
	const [name, setName] = useState(initial.name);
	const [trigger, setTrigger] = useState(initial.trigger);
	const [conditions, setConditions] = useState(initial.conditions);
	const [actions, setActions] = useState<KeyedAction[]>(() =>
		initial.actions.map((action) => ({ key: crypto.randomUUID(), action })),
	);

	const TriggerForm = triggerEntry(trigger).Form;
	const triggerComplete =
		triggerEntry(trigger).complete?.(trigger, context) ?? true;
	const incomplete = actions.filter(
		({ action }) => !actionEntry(action).complete(action, context),
	).length;
	const problem =
		name.trim() === ""
			? "Give the rule a name."
			: !triggerComplete
				? "Pick a state or label for the trigger that still exists."
				: incomplete > 0
					? "Finish every action: pick what it sets, or write the comment."
					: null;

	const setAction = (key: string, action: AutomationRuleAction) =>
		setActions((current) =>
			current.map((entry) => (entry.key === key ? { key, action } : entry)),
		);

	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (problem) return;
				onSubmit({
					name: name.trim(),
					trigger,
					conditions: { ...conditions, query: conditions.query?.trim() ?? "" },
					actions: actions.map(({ action }) => action),
				});
			}}
		>
			<Input
				aria-label="Rule name"
				placeholder="Rule name, like Label urgent bugs"
				maxLength={80}
				value={name}
				onValueChange={(value) => setName(value)}
			/>
			<ol className="flex flex-col gap-3">
				<Step number={1} title="When" hint="what starts the rule">
					<div className="flex flex-wrap items-end gap-3">
						<Choice
							label="Trigger"
							value={trigger.type}
							options={triggerOptions}
							onChange={(type) =>
								type &&
								setTrigger(
									TRIGGERS[type as AutomationTrigger["type"]].create(context),
								)
							}
						/>
						{TriggerForm && (
							<TriggerForm
								value={trigger}
								onChange={setTrigger}
								context={context}
							/>
						)}
					</div>
				</Step>
				<Step number={2} title="If" hint="optional, which items it acts on">
					{CONDITIONS.map((entry) => (
						<entry.Form
							key={entry.key}
							value={conditions}
							onChange={setConditions}
							context={context}
						/>
					))}
				</Step>
				<Step number={3} title="Then" hint="what it does, in order">
					<ul className="flex flex-col gap-3">
						{actions.map(({ key, action: stored }, index) => {
							const { action, target } = splitTarget(stored);
							const ActionForm = actionEntry(action).Form;
							return (
								<li
									key={key}
									className="flex flex-wrap items-start gap-2 border-b pb-3 last:border-b-0 last:pb-0"
								>
									<Choice
										label={`Action ${index + 1}`}
										value={action.type}
										options={actionOptions}
										onChange={(type) =>
											type &&
											setAction(
												key,
												withTarget(
													ACTIONS[type as AutomationAction["type"]].create(
														context,
													),
													target,
												),
											)
										}
									/>
									<Choice
										label={`Which items step ${index + 1} changes`}
										value={target ?? "item"}
										options={targetOptions}
										onChange={(next) =>
											next &&
											setAction(
												key,
												withTarget(action, next as AutomationTarget),
											)
										}
									/>
									{ActionForm && (
										<ActionForm
											value={action}
											onChange={(next) =>
												setAction(key, withTarget(next, target))
											}
											context={context}
										/>
									)}
									{actions.length > 1 && (
										<Button
											type="button"
											variant="ghost"
											size="icon"
											aria-label={`Remove action ${index + 1}`}
											onClick={() =>
												setActions((current) =>
													current.filter((entry) => entry.key !== key),
												)
											}
										>
											<HugeiconsIcon icon={Delete02Icon} />
										</Button>
									)}
								</li>
							);
						})}
					</ul>
					{actions.length < MAX_ACTIONS && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="self-start"
							onClick={() =>
								setActions((current) => [
									...current,
									{
										key: crypto.randomUUID(),
										action: ACTIONS.add_comment.create(context),
									},
								])
							}
						>
							Add an action
						</Button>
					)}
				</Step>
			</ol>
			{problem && <p className="text-sm text-muted-foreground">{problem}</p>}
			<div className="flex flex-wrap gap-2">
				<Button type="submit" disabled={problem !== null || pending}>
					{submitLabel}
				</Button>
				<Button type="button" variant="outline" onClick={onCancel}>
					Cancel
				</Button>
			</div>
		</form>
	);
}
