import type {
	AutomationAction,
	AutomationConditions,
	AutomationRelationCondition,
	AutomationRuleAction,
	AutomationTarget,
	AutomationTrigger,
} from "@smelp/db";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { Textarea } from "#/components/ui/textarea";
import { ISSUE_PRIORITIES, ISSUE_PRIORITY_INFO } from "#/lib/issue-priorities";
import { QueryInput } from "./query-input";

// The trigger, condition and action pickers are built from these entries. A new
// trigger or action type in @smelp/db fails typecheck until it has an entry here.

export type RuleContext = {
	states: { id: string; name: string; group: string }[];
	labels: { id: string; name: string }[];
	members: { userId: string; displayName: string }[];
	cycles: { id: string; name: string }[];
	modules: { id: string; name: string }[];
	webhooks: { id: string; url: string; active: boolean }[];
	workspaceId: string;
	projectId: string;
};

export type FormProps<T> = {
	value: T;
	onChange: (next: T) => void;
	context: RuleContext;
};

type TriggerType = AutomationTrigger["type"];
type TriggerOf<K extends TriggerType> = AutomationTrigger & { type: K };
type ActionType = AutomationAction["type"];
type ActionOf<K extends ActionType> = AutomationAction & { type: K };

export type TriggerEntry<T> = {
	label: string;
	create: (context: RuleContext) => T;
	/** Reads after "When", like "an item moves to Done". */
	describe: (value: T, context: RuleContext) => string;
	/** Whether everything it names exists, when it names anything. */
	complete?: (value: T, context: RuleContext) => boolean;
	Form?: (props: FormProps<T>) => ReactNode;
};

/** How a step names the items an action changes. */
export type Subject = {
	/** "it", or "its parent". */
	it: string;
	/** "its", or "its parent's". */
	its: string;
	/** Follows a step that doesn't name the item, like " on its parent". Empty for the item itself. */
	on: string;
};

export const SUBJECTS: Record<AutomationTarget, Subject & { label: string }> = {
	item: { label: "This item", it: "it", its: "its", on: "" },
	parent: {
		label: "Its parent",
		it: "its parent",
		its: "its parent's",
		on: " on its parent",
	},
	sub_items: {
		label: "Its sub-items",
		it: "its sub-items",
		its: "its sub-items'",
		on: " on its sub-items",
	},
	blocked_items: {
		label: "Items it blocks",
		it: "the items it blocks",
		its: "the blocked items'",
		on: " on the items it blocks",
	},
};

export type ActionEntry<T> = {
	label: string;
	create: (context: RuleContext) => T;
	/** Reads as a step, like "add label hot" or "move its parent to Done". */
	describe: (value: T, context: RuleContext, subject: Subject) => string;
	/** Whether everything it names exists, so the rule can be saved. */
	complete: (value: T, context: RuleContext) => boolean;
	Form?: (props: FormProps<T>) => ReactNode;
};

export type ConditionEntry = {
	key: keyof AutomationConditions;
	label: string;
	describe: (value: AutomationConditions) => string | null;
	Form: (props: FormProps<AutomationConditions>) => ReactNode;
};

const ANY = "__any__";

const named = (
	list: { id: string; name: string }[],
	id: string | null | undefined,
	what: string,
) => {
	const name = list.find((item) => item.id === id)?.name;
	return name === undefined ? `a deleted ${what}` : `${what} ${name}`;
};

const nameIn = (
	list: { id: string; name: string }[],
	id: string | null | undefined,
	what: string,
) => list.find((item) => item.id === id)?.name ?? `a deleted ${what}`;

const memberName = (context: RuleContext, userId: string | null) =>
	context.members.find((member) => member.userId === userId)?.displayName ??
	"someone who left the project";

export function Choice({
	label,
	value,
	options,
	anyLabel,
	placeholder,
	onChange,
}: {
	label: string;
	value: string | null | undefined;
	options: { value: string; label: string }[];
	/** Offers a choice that means no value, like "Any state" or "No one". */
	anyLabel?: string;
	placeholder?: string;
	onChange: (value: string | null) => void;
}) {
	const items = anyLabel
		? [{ value: ANY, label: anyLabel }, ...options]
		: options;
	const gone =
		Boolean(value) && !options.some((option) => option.value === value);
	const current = gone ? null : value ? value : anyLabel ? ANY : null;
	return (
		<Select
			items={items}
			value={current}
			placeholder={
				gone
					? "Deleted, pick another"
					: (placeholder ?? `Pick a ${label.toLowerCase()}`)
			}
			onValueChange={(next) => {
				if (next === null) return;
				onChange(next === ANY ? null : (next as string));
			}}
		>
			<SelectTrigger aria-label={label} className="w-full min-w-0 sm:w-56">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<span aria-hidden className="text-xs text-muted-foreground">
				{label}
			</span>
			{children}
		</div>
	);
}

const has = (list: { id: string }[], id: string | null | undefined) =>
	!id || list.some((item) => item.id === id);
const hasMember = (context: RuleContext, userId: string | null) =>
	userId === null || context.members.some((member) => member.userId === userId);

const stateOptions = (context: RuleContext) =>
	context.states.map((state) => ({ value: state.id, label: state.name }));
const labelOptions = (context: RuleContext) =>
	context.labels.map((label) => ({ value: label.id, label: label.name }));

export const WEEKDAYS = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];

const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

function HourChoice({
	hour,
	onChange,
}: {
	hour: number;
	onChange: (hour: number) => void;
}) {
	return (
		<Labelled label="At (server time)">
			<Choice
				label="Hour, in the server's time zone"
				value={String(hour)}
				options={Array.from({ length: 24 }, (_, index) => ({
					value: String(index),
					label: hourLabel(index),
				}))}
				onChange={(next) => next !== null && onChange(Number(next))}
			/>
		</Labelled>
	);
}

function ServerTimeHint({ children }: { children: ReactNode }) {
	return (
		<p className="text-xs text-muted-foreground">
			The hour is in the server's time zone. {children}
		</p>
	);
}

function LabelTriggerForm<K extends "label_added" | "label_removed">({
	value,
	onChange,
	context,
}: FormProps<TriggerOf<K>>) {
	return (
		<Labelled label="Label">
			<Choice
				label="Label"
				value={value.labelId}
				options={labelOptions(context)}
				anyLabel="Any label"
				onChange={(labelId) => onChange({ ...value, labelId })}
			/>
		</Labelled>
	);
}

const labelTrigger = <K extends "label_added" | "label_removed">(
	type: K,
): TriggerEntry<TriggerOf<K>> => ({
	label: type === "label_added" ? "A label is added" : "A label is removed",
	create: () => ({ type, labelId: null }) as TriggerOf<K>,
	describe: (value, context) =>
		`${value.labelId ? named(context.labels, value.labelId, "label") : "a label"} is ${type === "label_added" ? "added to" : "removed from"} an item`,
	complete: (value, context) => has(context.labels, value.labelId),
	Form: LabelTriggerForm<K>,
});

export const TRIGGERS: { [K in TriggerType]: TriggerEntry<TriggerOf<K>> } = {
	item_created: {
		label: "An item is created",
		create: () => ({ type: "item_created" }),
		describe: () => "an item is created",
	},
	state_changed: {
		label: "The state changes",
		create: () => ({
			type: "state_changed",
			fromStateId: null,
			toStateId: null,
		}),
		describe: (value, context) => {
			const from = value.fromStateId
				? ` from ${nameIn(context.states, value.fromStateId, "state")}`
				: "";
			const to = value.toStateId
				? ` to ${nameIn(context.states, value.toStateId, "state")}`
				: "";
			return from || to
				? `an item moves${from}${to}`
				: "an item's state changes";
		},
		complete: (value, context) =>
			has(context.states, value.fromStateId) &&
			has(context.states, value.toStateId),
		Form: ({ value, onChange, context }) => (
			<div className="flex flex-wrap gap-3">
				<Labelled label="From">
					<Choice
						label="From state"
						value={value.fromStateId}
						options={stateOptions(context)}
						anyLabel="Any state"
						onChange={(fromStateId) => onChange({ ...value, fromStateId })}
					/>
				</Labelled>
				<Labelled label="To">
					<Choice
						label="To state"
						value={value.toStateId}
						options={stateOptions(context)}
						anyLabel="Any state"
						onChange={(toStateId) => onChange({ ...value, toStateId })}
					/>
				</Labelled>
			</div>
		),
	},
	assignee_changed: {
		label: "The assignee changes",
		create: () => ({ type: "assignee_changed" }),
		describe: () => "an item's assignee changes",
	},
	priority_changed: {
		label: "The priority changes",
		create: () => ({ type: "priority_changed" }),
		describe: () => "an item's priority changes",
	},
	label_added: labelTrigger("label_added"),
	label_removed: labelTrigger("label_removed"),
	comment_added: {
		label: "A comment is added",
		create: () => ({ type: "comment_added" }),
		describe: () => "someone comments on an item",
	},
	sub_item_state_changed: {
		label: "A sub-item changes state",
		create: () => ({ type: "sub_item_state_changed", toStateId: null }),
		describe: (value, context) =>
			value.toStateId
				? `one of an item's sub-items moves to ${nameIn(context.states, value.toStateId, "state")}`
				: "one of an item's sub-items changes state",
		complete: (value, context) => has(context.states, value.toStateId),
		Form: ({ value, onChange, context }) => (
			<Labelled label="To">
				<Choice
					label="Sub-item's new state"
					value={value.toStateId}
					options={stateOptions(context)}
					anyLabel="Any state"
					onChange={(toStateId) => onChange({ ...value, toStateId })}
				/>
			</Labelled>
		),
	},
	blocker_completed: {
		label: "A blocking item is done",
		create: () => ({ type: "blocker_completed" }),
		describe: () => "an item that blocks it is completed or cancelled",
	},
	schedule: {
		label: "On a schedule",
		create: () => ({ type: "schedule", frequency: "daily", hour: 9 }),
		describe: (value) =>
			value.frequency === "daily"
				? `it's ${hourLabel(value.hour)} server time, every day`
				: `it's ${hourLabel(value.hour)} server time on a ${WEEKDAYS[value.weekday] ?? "day"}`,
		Form: ({ value, onChange }) => (
			<div className="flex flex-col gap-2">
				<div className="flex flex-wrap gap-3">
					<Labelled label="How often">
						<Choice
							label="How often"
							value={value.frequency}
							options={[
								{ value: "daily", label: "Every day" },
								{ value: "weekly", label: "Every week" },
							]}
							onChange={(frequency) =>
								onChange(
									frequency === "weekly"
										? {
												type: "schedule",
												frequency: "weekly",
												weekday: 1,
												hour: value.hour,
											}
										: {
												type: "schedule",
												frequency: "daily",
												hour: value.hour,
											},
								)
							}
						/>
					</Labelled>
					{value.frequency === "weekly" && (
						<Labelled label="On">
							<Choice
								label="Weekday"
								value={String(value.weekday)}
								options={WEEKDAYS.map((day, index) => ({
									value: String(index),
									label: day,
								}))}
								onChange={(weekday) =>
									weekday !== null &&
									onChange({ ...value, weekday: Number(weekday) })
								}
							/>
						</Labelled>
					)}
					<HourChoice
						hour={value.hour}
						onChange={(hour) => onChange({ ...value, hour })}
					/>
				</div>
				<ServerTimeHint>
					It acts on every item that matches the search in step 2.
				</ServerTimeHint>
			</div>
		),
	},
	due_date: {
		label: "A due date comes up",
		create: () => ({ type: "due_date", days: 1, when: "before", hour: 9 }),
		describe: (value) => {
			const at = `at ${hourLabel(value.hour)} server time`;
			if (value.days === 0) return `an item is due today, ${at}`;
			const days = `${value.days} ${value.days === 1 ? "day" : "days"}`;
			return value.when === "before"
				? `an item is due in ${days}, ${at}`
				: `an item is ${days} past its due date, ${at}`;
		},
		Form: ({ value, onChange }) => (
			<div className="flex flex-col gap-2">
				<div className="flex flex-wrap gap-3">
					<Labelled label="Days">
						<Input
							aria-label="Days"
							type="number"
							min={0}
							max={365}
							className="w-24"
							value={String(value.days)}
							onValueChange={(days) =>
								onChange({
									...value,
									days: Math.max(0, Math.min(365, Number(days) || 0)),
								})
							}
						/>
					</Labelled>
					<Labelled label="Before or after">
						<Choice
							label="Before or after"
							value={value.when}
							options={[
								{ value: "before", label: "Before the due date" },
								{ value: "after", label: "After the due date" },
							]}
							onChange={(when) =>
								(when === "before" || when === "after") &&
								onChange({ ...value, when })
							}
						/>
					</Labelled>
					<HourChoice
						hour={value.hour}
						onChange={(hour) => onChange({ ...value, hour })}
					/>
				</div>
				<ServerTimeHint>
					It runs once per item for each due date.
				</ServerTimeHint>
			</div>
		),
	},
};

const RELATION_CHECKS: {
	type: AutomationRelationCondition["type"];
	label: string;
	describe: string;
}[] = [
	{
		type: "all_sub_items_completed",
		label: "All its sub-items are done",
		describe: "all its sub-items are done",
	},
	{
		type: "any_sub_item_started",
		label: "One of its sub-items has started",
		describe: "one of its sub-items has started",
	},
	{
		type: "has_open_blocker",
		label: "Something still blocks it",
		describe: "something still blocks it",
	},
	{
		type: "no_open_blocker",
		label: "Nothing blocks it any more",
		describe: "nothing blocks it any more",
	},
];

const OPPOSITE: Partial<
	Record<
		AutomationRelationCondition["type"],
		AutomationRelationCondition["type"]
	>
> = {
	has_open_blocker: "no_open_blocker",
	no_open_blocker: "has_open_blocker",
};

export const CONDITIONS: ConditionEntry[] = [
	{
		key: "query",
		label: "Matches a search",
		describe: (value) =>
			value.query?.trim() ? `it matches ${value.query.trim()}` : null,
		Form: ({ value, onChange, context }) => (
			<QueryInput
				value={value.query ?? ""}
				onChange={(query) => onChange({ ...value, query })}
				members={context.members.map((member) => member.displayName)}
				projectId={context.projectId}
			/>
		),
	},
	{
		key: "relations",
		label: "Sub-items and blockers",
		describe: (value) => {
			const checks = RELATION_CHECKS.filter((check) =>
				value.relations?.some((relation) => relation.type === check.type),
			).map((check) => check.describe);
			return checks.length > 0 ? checks.join(" and ") : null;
		},
		Form: ({ value, onChange }) => {
			const checked = new Set(
				value.relations?.map((relation) => relation.type),
			);
			const toggle = (
				type: AutomationRelationCondition["type"],
				on: boolean,
			) => {
				const next = new Set(checked);
				if (on) {
					next.add(type);
					const opposite = OPPOSITE[type];
					if (opposite) next.delete(opposite);
				} else next.delete(type);
				const relations = RELATION_CHECKS.filter((check) =>
					next.has(check.type),
				).map((check) => ({ type: check.type }));
				const { relations: _, ...rest } = value;
				onChange(relations.length > 0 ? { ...rest, relations } : rest);
			};
			return (
				<fieldset className="flex flex-col gap-2">
					<legend className="mb-1 text-xs text-muted-foreground">
						Only when
					</legend>
					{RELATION_CHECKS.map((check) => (
						<label key={check.type} className="flex items-center gap-2 text-sm">
							<Checkbox
								checked={checked.has(check.type)}
								onCheckedChange={(on) => toggle(check.type, on === true)}
							/>
							{check.label}
						</label>
					))}
				</fieldset>
			);
		},
	},
];

function LabelActionForm<K extends "add_label" | "remove_label">({
	value,
	onChange,
	context,
}: FormProps<ActionOf<K>>) {
	return (
		<Choice
			label="Label"
			value={value.labelId}
			options={labelOptions(context)}
			placeholder={
				context.labels.length === 0 ? "Add a label in Labels first" : undefined
			}
			onChange={(labelId) => labelId && onChange({ ...value, labelId })}
		/>
	);
}

const labelAction = <K extends "add_label" | "remove_label">(
	type: K,
): ActionEntry<ActionOf<K>> => ({
	label: type === "add_label" ? "Add a label" : "Remove a label",
	create: (context) =>
		({ type, labelId: context.labels[0]?.id ?? "" }) as ActionOf<K>,
	describe: (value, context, { on }) =>
		`${type === "add_label" ? "add" : "remove"} ${named(context.labels, value.labelId, "label")}${on}`,
	complete: (value, context) =>
		value.labelId !== "" && has(context.labels, value.labelId),
	Form: LabelActionForm<K>,
});

type DueMode = "in_days" | "on_day" | "clear";
const dueMode = (value: ActionOf<"set_due_date">): DueMode =>
	"inDays" in value ? "in_days" : value.dueDate === null ? "clear" : "on_day";

export const ACTIONS: { [K in ActionType]: ActionEntry<ActionOf<K>> } = {
	set_state: {
		label: "Move to a state",
		create: (context) => ({
			type: "set_state",
			stateId: context.states[0]?.id ?? "",
		}),
		describe: (value, context, { it }) =>
			`move ${it} to ${nameIn(context.states, value.stateId, "state")}`,
		complete: (value, context) =>
			value.stateId !== "" && has(context.states, value.stateId),
		Form: ({ value, onChange, context }) => (
			<Choice
				label="State"
				value={value.stateId}
				options={stateOptions(context)}
				onChange={(stateId) => stateId && onChange({ ...value, stateId })}
			/>
		),
	},
	set_assignee: {
		label: "Assign",
		create: (context) => ({
			type: "set_assignee",
			userId: context.members[0]?.userId ?? null,
		}),
		describe: (value, context, { it }) =>
			value.userId === null
				? `unassign ${it}`
				: `assign ${it} to ${memberName(context, value.userId)}`,
		complete: (value, context) => hasMember(context, value.userId),
		Form: ({ value, onChange, context }) => (
			<Choice
				label="Assignee"
				value={value.userId}
				options={context.members.map((member) => ({
					value: member.userId,
					label: member.displayName,
				}))}
				anyLabel="No one"
				onChange={(userId) => onChange({ ...value, userId })}
			/>
		),
	},
	set_priority: {
		label: "Set the priority",
		create: () => ({ type: "set_priority", priority: "high" }),
		describe: (value, _context, { on }) =>
			`set priority to ${ISSUE_PRIORITY_INFO[value.priority].label.toLowerCase()}${on}`,
		complete: () => true,
		Form: ({ value, onChange }) => (
			<Choice
				label="Priority"
				value={value.priority}
				options={ISSUE_PRIORITIES.map((priority) => ({
					value: priority,
					label: ISSUE_PRIORITY_INFO[priority].label,
				}))}
				onChange={(priority) =>
					priority &&
					onChange({
						...value,
						priority: priority as (typeof ISSUE_PRIORITIES)[number],
					})
				}
			/>
		),
	},
	set_due_date: {
		label: "Set the due date",
		create: () => ({ type: "set_due_date", inDays: 7 }),
		describe: (value, _context, { it, its }) =>
			"inDays" in value
				? `make ${it} due in ${value.inDays} ${value.inDays === 1 ? "day" : "days"}`
				: value.dueDate === null
					? `clear ${its} due date`
					: `make ${it} due on ${value.dueDate}`,
		complete: (value) => "inDays" in value || value.dueDate !== "",
		Form: ({ value, onChange }) => {
			const mode = dueMode(value);
			return (
				<div className="flex flex-wrap gap-2">
					<Choice
						label="Due date"
						value={mode}
						options={[
							{ value: "in_days", label: "Days after the rule runs" },
							{ value: "on_day", label: "On a day" },
							{ value: "clear", label: "No due date" },
						]}
						onChange={(next) => {
							if (next === "in_days")
								onChange({ type: "set_due_date", inDays: 7 });
							if (next === "on_day")
								onChange({ type: "set_due_date", dueDate: "" });
							if (next === "clear")
								onChange({ type: "set_due_date", dueDate: null });
						}}
					/>
					{"inDays" in value && (
						<Input
							aria-label="Days"
							type="number"
							min={0}
							max={3650}
							className="w-24"
							value={String(value.inDays)}
							onValueChange={(days) =>
								onChange({
									type: "set_due_date",
									inDays: Math.max(0, Math.min(3650, Number(days) || 0)),
								})
							}
						/>
					)}
					{mode === "on_day" && !("inDays" in value) && (
						<Input
							aria-label="Day"
							type="date"
							className="w-44"
							value={value.dueDate ?? ""}
							onValueChange={(dueDate) =>
								onChange({ type: "set_due_date", dueDate })
							}
						/>
					)}
				</div>
			);
		},
	},
	set_cycle: {
		label: "Put in a cycle",
		create: (context) => ({
			type: "set_cycle",
			cycleId: context.cycles[0]?.id ?? null,
		}),
		describe: (value, context, { it }) =>
			value.cycleId === null
				? `take ${it} out of its cycle`
				: `put ${it} in ${named(context.cycles, value.cycleId, "cycle")}`,
		complete: (value, context) => has(context.cycles, value.cycleId),
		Form: ({ value, onChange, context }) => (
			<Choice
				label="Cycle"
				value={value.cycleId}
				options={context.cycles.map((cycle) => ({
					value: cycle.id,
					label: cycle.name,
				}))}
				anyLabel="No cycle"
				onChange={(cycleId) => onChange({ ...value, cycleId })}
			/>
		),
	},
	set_module: {
		label: "Put in a module",
		create: (context) => ({
			type: "set_module",
			moduleId: context.modules[0]?.id ?? null,
		}),
		describe: (value, context, { it }) =>
			value.moduleId === null
				? `take ${it} out of its module`
				: `put ${it} in ${named(context.modules, value.moduleId, "module")}`,
		complete: (value, context) => has(context.modules, value.moduleId),
		Form: ({ value, onChange, context }) => (
			<Choice
				label="Module"
				value={value.moduleId}
				options={context.modules.map((module) => ({
					value: module.id,
					label: module.name,
				}))}
				anyLabel="No module"
				onChange={(moduleId) => onChange({ ...value, moduleId })}
			/>
		),
	},
	add_label: labelAction("add_label"),
	remove_label: labelAction("remove_label"),
	add_comment: {
		label: "Add a comment",
		create: () => ({ type: "add_comment", body: "" }),
		describe: (value, _context, { on }) =>
			`comment “${value.body.trim()}”${on}`,
		complete: (value) => value.body.trim() !== "",
		Form: ({ value, onChange }) => (
			<Textarea
				aria-label="Comment"
				placeholder="What the comment says."
				className="min-h-16 w-full sm:min-w-72 sm:flex-1"
				maxLength={10_000}
				value={value.body}
				onValueChange={(body) => onChange({ ...value, body })}
			/>
		),
	},
	notify: {
		label: "Notify someone",
		create: () => ({ type: "notify", to: "assignee" }),
		describe: (value, context, { it, its }) =>
			value.to === "user"
				? `notify ${memberName(context, value.userId)} about ${it}`
				: `notify ${its} ${value.to}`,
		complete: (value, context) =>
			value.to !== "user" || hasMember(context, value.userId),
		Form: ({ value, onChange, context }) => (
			<Choice
				label="Who to notify"
				value={value.to === "user" ? `user:${value.userId}` : value.to}
				options={[
					{ value: "assignee", label: "Its assignee" },
					{ value: "reporter", label: "Its reporter" },
					{ value: "watchers", label: "Its watchers" },
					...context.members.map((member) => ({
						value: `user:${member.userId}`,
						label: member.displayName,
					})),
				]}
				onChange={(to) => {
					if (to === "assignee" || to === "reporter" || to === "watchers")
						onChange({ type: "notify", to });
					else if (to?.startsWith("user:"))
						onChange({ type: "notify", to: "user", userId: to.slice(5) });
				}}
			/>
		),
	},
	send_webhook: {
		label: "Send to a webhook",
		create: (context) => ({
			type: "send_webhook",
			webhookId: context.webhooks[0]?.id ?? "",
		}),
		describe: (value, context, { it }) => {
			const url = context.webhooks.find(
				(webhook) => webhook.id === value.webhookId,
			)?.url;
			return url === undefined
				? `send ${it} to a deleted webhook`
				: `send ${it} to ${url}`;
		},
		complete: (value, context) =>
			value.webhookId !== "" && has(context.webhooks, value.webhookId),
		Form: ({ value, onChange, context }) =>
			context.webhooks.length === 0 ? (
				<p className="self-center text-sm text-muted-foreground">
					This project has no webhooks yet. Add one in{" "}
					<Link
						to="/$id/settings/projects/$projectId/webhooks"
						params={{ id: context.workspaceId, projectId: context.projectId }}
						className="underline underline-offset-2"
					>
						Webhooks
					</Link>
					.
				</p>
			) : (
				<Choice
					label="Webhook"
					value={value.webhookId}
					options={context.webhooks.map((webhook) => ({
						value: webhook.id,
						label: webhook.active ? webhook.url : `${webhook.url} (paused)`,
					}))}
					onChange={(webhookId) =>
						webhookId && onChange({ ...value, webhookId })
					}
				/>
			),
	},
};

export const triggerEntry = (trigger: AutomationTrigger) =>
	TRIGGERS[trigger.type] as TriggerEntry<AutomationTrigger>;

export const actionEntry = (action: AutomationAction) =>
	ACTIONS[action.type] as ActionEntry<AutomationAction>;

export const describeTrigger = (
	trigger: AutomationTrigger,
	context: RuleContext,
) => triggerEntry(trigger).describe(trigger, context);

export const describeAction = (
	action: AutomationRuleAction,
	context: RuleContext,
) =>
	actionEntry(action).describe(
		action,
		context,
		SUBJECTS[action.target ?? "item"],
	);
