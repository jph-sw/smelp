import type { RequiredField } from "@smelp/db";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { cyclesQueryOptions } from "#/lib/data/cycle";
import { labelsQueryOptions } from "#/lib/data/label";
import { modulesQueryOptions } from "#/lib/data/module";
import { projectMembersQueryOptions } from "#/lib/data/project-members";
import { ISSUE_PRIORITIES } from "#/lib/issue-priorities";
import {
	type RequiredFieldValues,
	requiredFieldsSentence,
} from "#/lib/required-fields";
import { AssigneeSelect } from "../issue/assignee-select";
import { ISSUE_PRIORITY_ITEMS } from "../issue/issue-priority-icon";
import { LabelSelect } from "../issue/label-select";
import { Button } from "../ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog";
import { Field, FieldGroup, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectItemIcon,
	SelectTrigger,
	SelectValue,
} from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
	answerRequiredFields,
	type RequiredFieldsRequest,
	useRequiredFieldsRequest,
} from "./required-fields-dialog-store";

const PRIORITY_ITEMS = ISSUE_PRIORITY_ITEMS.filter(
	(item) => item.value !== "none",
);

type Priority = NonNullable<RequiredFieldValues["priority"]>;
const isPriority = (value: string): value is Priority =>
	value !== "none" && ISSUE_PRIORITIES.some((priority) => priority === value);

// Asks for exactly the fields a state requires and the item lacks, then lets
// the move or create go on with them. Mounted once, opened from anywhere.
export function RequiredFieldsDialog() {
	const request = useRequiredFieldsRequest();
	return (
		<Dialog
			open={request !== null}
			onOpenChange={(open) => {
				if (!open) answerRequiredFields(null);
			}}
		>
			<DialogContent className="sm:max-w-md">
				{request && (
					<RequiredFieldsForm
						// A new request starts with empty fields.
						key={`${request.stateName}:${request.missing.join()}`}
						request={request}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function RequiredFieldsForm({ request }: { request: RequiredFieldsRequest }) {
	const { projectId, missing } = request;
	const asks = (field: RequiredField) => missing.includes(field);
	const { data: members } = useQuery({
		...projectMembersQueryOptions({ projectId }),
		enabled: asks("assignee"),
	});
	const { data: labels } = useQuery({
		...labelsQueryOptions({ projectId }),
		enabled: asks("label"),
	});
	const { data: cycles } = useQuery({
		...cyclesQueryOptions({ projectId }),
		enabled: asks("cycle"),
	});
	const { data: modules } = useQuery({
		...modulesQueryOptions({ projectId }),
		enabled: asks("module"),
	});

	const [assignee, setAssignee] = useState<string | null>(null);
	const [estimate, setEstimate] = useState("");
	const [dueDate, setDueDate] = useState("");
	const [priority, setPriority] = useState<Priority | null>(null);
	const [labelIds, setLabelIds] = useState<string[]>([]);
	const [description, setDescription] = useState("");
	const [cycleId, setCycleId] = useState<string | null>(null);
	const [moduleId, setModuleId] = useState<string | null>(null);
	const ids = {
		estimate: useId(),
		dueDate: useId(),
		description: useId(),
	};

	const estimateValue = estimate.trim() === "" ? null : Number(estimate);
	const validEstimate =
		estimateValue !== null &&
		Number.isFinite(estimateValue) &&
		estimateValue >= 0 &&
		estimateValue <= 1000;
	const filled: Record<RequiredField, boolean> = {
		assignee: assignee !== null,
		estimate: validEstimate,
		dueDate: /^\d{4}-\d{2}-\d{2}$/.test(dueDate),
		priority: priority !== null,
		label: labelIds.length > 0,
		description: description.trim() !== "",
		cycle: cycleId !== null,
		module: moduleId !== null,
	};
	const ready = missing.every((field) => filled[field]);

	const submit = () => {
		if (!ready) return;
		answerRequiredFields({
			...(asks("assignee") && assignee ? { assignee } : {}),
			...(asks("estimate") && estimateValue !== null
				? { estimate: estimateValue }
				: {}),
			...(asks("dueDate") ? { dueDate } : {}),
			...(asks("priority") && priority ? { priority } : {}),
			...(asks("label") ? { labelIds } : {}),
			...(asks("description") ? { description } : {}),
			...(asks("cycle") && cycleId ? { cycleId } : {}),
			...(asks("module") && moduleId ? { moduleId } : {}),
		});
	};

	const openCycles = (cycles ?? []).filter(
		(cycle) => cycle.status !== "completed",
	);

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
		>
			<DialogHeader>
				<DialogTitle>{request.stateName} needs more</DialogTitle>
				<DialogDescription>
					{request.action === "create"
						? `A new work item in ${request.stateName} needs ${requiredFieldsSentence(missing)}.`
						: request.count && request.count > 1
							? `Moving ${request.count} work items to ${request.stateName} needs ${requiredFieldsSentence(missing)}. What you pick goes on the ones that lack it.`
							: `A work item needs ${requiredFieldsSentence(missing)} to move to ${request.stateName}.`}
				</DialogDescription>
			</DialogHeader>
			<FieldGroup className="py-4">
				{asks("assignee") && (
					<Field>
						{/* A FieldLabel would name the popup's search input. */}
						<div className="text-xs font-medium text-foreground">Assignee</div>
						<AssigneeSelect
							value={assignee}
							members={members ?? []}
							className="w-full"
							offerSelf
							onChange={setAssignee}
						/>
					</Field>
				)}
				{asks("estimate") && (
					<Field>
						<FieldLabel htmlFor={ids.estimate}>Estimate</FieldLabel>
						<Input
							id={ids.estimate}
							type="number"
							inputMode="decimal"
							min={0}
							max={1000}
							step="any"
							placeholder="Points"
							value={estimate}
							onValueChange={(value) => setEstimate(value)}
						/>
					</Field>
				)}
				{asks("dueDate") && (
					<Field>
						<FieldLabel htmlFor={ids.dueDate}>Due date</FieldLabel>
						<Input
							id={ids.dueDate}
							type="date"
							value={dueDate}
							onValueChange={(value) => setDueDate(value)}
						/>
					</Field>
				)}
				{asks("priority") && (
					<Field>
						<div className="text-xs font-medium text-foreground">Priority</div>
						<Select
							items={PRIORITY_ITEMS}
							value={priority}
							onValueChange={(next) =>
								next && isPriority(next) && setPriority(next)
							}
						>
							<SelectTrigger aria-label="Priority" className="w-full">
								<SelectValue placeholder="Pick a priority" />
							</SelectTrigger>
							<SelectContent>
								{PRIORITY_ITEMS.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										<SelectItemIcon>{item.icon}</SelectItemIcon>
										{item.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
				)}
				{asks("label") && (
					<Field>
						<div className="text-xs font-medium text-foreground">Labels</div>
						<LabelSelect
							value={labelIds}
							labels={labels ?? []}
							className="w-full"
							onChange={setLabelIds}
						/>
					</Field>
				)}
				{asks("description") && (
					<Field>
						<FieldLabel htmlFor={ids.description}>Description</FieldLabel>
						<Textarea
							id={ids.description}
							className="min-h-20"
							value={description}
							onValueChange={(value) => setDescription(value)}
						/>
					</Field>
				)}
				{asks("cycle") && (
					<IdSelect
						label="Cycle"
						placeholder="Pick a cycle"
						value={cycleId}
						items={openCycles}
						onChange={setCycleId}
					/>
				)}
				{asks("module") && (
					<IdSelect
						label="Module"
						placeholder="Pick a module"
						value={moduleId}
						items={modules ?? []}
						onChange={setModuleId}
					/>
				)}
			</FieldGroup>
			<DialogFooter>
				<Button
					type="button"
					variant="ghost"
					onClick={() => answerRequiredFields(null)}
				>
					Cancel
				</Button>
				<Button type="submit" disabled={!ready}>
					{request.action === "create" ? "Create work item" : "Move"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function IdSelect({
	label,
	placeholder,
	value,
	items,
	onChange,
}: {
	label: string;
	placeholder: string;
	value: string | null;
	items: { id: string; name: string }[];
	onChange: (id: string) => void;
}) {
	const options = items.map((item) => ({ value: item.id, label: item.name }));
	return (
		<Field>
			<div className="text-xs font-medium text-foreground">{label}</div>
			<Select
				items={options}
				value={value}
				onValueChange={(next) => next && onChange(next)}
			>
				<SelectTrigger aria-label={label} className="w-full">
					<SelectValue placeholder={placeholder} />
				</SelectTrigger>
				<SelectContent>
					{options.map((option) => (
						<SelectItem key={option.value} value={option.value}>
							{option.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</Field>
	);
}
