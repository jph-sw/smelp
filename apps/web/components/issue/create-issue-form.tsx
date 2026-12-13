import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { CustomFieldValue } from "@smelp/db";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import * as v from "valibot";
import { useAppForm } from "#/hooks/form";
import {
	type CreateIssueDraft,
	defaultTemplateFor,
	deleteCreateIssueDraft,
	isEmptyCreateIssueDraft,
	readCreateIssueDraft,
	saveCreateIssueDraft,
	switchDraftTemplate,
	switchTemplateFieldValues,
} from "#/lib/create-issue-draft";
import {
	customFieldsQueryOptions,
	mergeCustomFieldValues,
} from "#/lib/data/custom-field";
import { invalidateCycles } from "#/lib/data/cycle";
import {
	type IssueTemplate,
	issueTemplatesQueryOptions,
} from "#/lib/data/issue-template";
import { labelsQueryOptions } from "#/lib/data/label";
import { moduleQueryKeys } from "#/lib/data/module";
import { projectQueryOptions } from "#/lib/data/project";
import { projectMembersQueryOptions } from "#/lib/data/project-members";
import { releasesQueryOptions } from "#/lib/data/release";
import { statesQueryOptions } from "#/lib/data/state";
import { toastError } from "#/lib/errors";
import { ISSUE_PRIORITIES } from "#/lib/issue-priorities";
import { orpc } from "#/lib/orpc";
import { RichTextEditor } from "../rich-text/rich-text-editor";
import { Button } from "../ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../ui/collapsible";
import { Field, FieldGroup, FieldLabel } from "../ui/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { toast } from "../ui/toast";
import { askForCreateFields } from "../workflow/required-fields-dialog-store";
import { AssigneeSelect } from "./assignee-select";
import {
	type CreateIssueDialogParams,
	closeCreateIssueDialog,
} from "./create-issue-dialog-store";
import { CustomFieldControl } from "./custom-field-control";
import { ISSUE_PRIORITY_ITEMS } from "./issue-priority-icon";
import { issueTypeItems, useIssueTypes } from "./issue-type-icon";
import { LabelSelect } from "./label-select";
import { ReleaseSelect, releaseOptions } from "./release-select";

const CreateIssueSchema = v.object({
	title: v.pipe(
		v.string(),
		v.minLength(1, "Enter a title."),
		v.maxLength(120, "Use at most 120 characters."),
	),
	description: v.string(),
	type: v.string(),
	priority: v.picklist(ISSUE_PRIORITIES),
	assignee: v.undefinedable(v.nullable(v.string())),
	labelIds: v.array(v.string()),
	templateId: v.undefinedable(v.nullable(v.string())),
});

const NO_TEMPLATE = "none";

export function CreateIssueForm({
	params,
	createAnother,
	onCreateAnotherChange,
	onDiscard,
}: {
	params: CreateIssueDialogParams;
	createAnother: boolean;
	onCreateAnotherChange: (createAnother: boolean) => void;
	onDiscard: () => void;
}) {
	const { data: states } = useQuery(
		statesQueryOptions({ projectId: params.projectId }),
	);
	const { data: members } = useQuery(
		projectMembersQueryOptions({ projectId: params.projectId }),
	);
	const { data: project } = useQuery(
		projectQueryOptions({ projectId: params.projectId }),
	);
	const { data: templates } = useQuery(
		issueTemplatesQueryOptions({ projectId: params.projectId }),
	);
	const { data: labels } = useQuery(
		labelsQueryOptions({ projectId: params.projectId }),
	);
	const { data: customFields } = useQuery(
		customFieldsQueryOptions({ projectId: params.projectId }),
	);
	const { data: releases } = useQuery(
		releasesQueryOptions({ projectId: params.projectId }),
	);
	const types = useIssueTypes(params.projectId);
	// An empty type means the project's first, which a new item gets anyway.
	const typeOrDefault = (type: string) => type || types[0]?.name || "";
	// Kept beside the form rather than in the draft: they're left as they are
	// for the next item when "Create another" is on.
	const [fieldValues, setFieldValues] = useState<
		Record<string, CustomFieldValue>
	>({});
	const [fixReleaseIds, setFixReleaseIds] = useState<string[]>([]);
	const templateOf = (id: string | null | undefined): IssueTemplate | null =>
		templates?.find((template) => template.id === id) ?? null;
	const defaultAssignee = members?.some(
		(member) => member.userId === project?.defaultAssigneeUserId,
	)
		? (project?.defaultAssigneeUserId ?? null)
		: null;
	const { destination } = params;
	const stateId =
		destination?.kind === "state"
			? destination.id
			: states?.find((state) => state.isDefault)?.id;
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const descriptionLabel = useId();
	const descriptionHint = useId();
	const [defaultValues] = useState(() => readCreateIssueDraft(params));
	const formElement = useRef<HTMLFormElement>(null);

	const form = useAppForm({
		defaultValues,
		validators: {
			onSubmit: CreateIssueSchema,
		},
		listeners: {
			onChange: ({ formApi }) => {
				saveCreateIssueDraft(
					params,
					formApi.state.values,
					templateOf(formApi.state.values.templateId),
				);
			},
		},
		onSubmit: async ({ value }) => {
			if (!stateId) {
				toast({
					type: "error",
					description: "No default state found for this project.",
				});
				return;
			}

			// A state that asks for fields the draft lacks asks for them first.
			const extra = await askForCreateFields(
				params.projectId,
				states?.find((state) => state.id === stateId),
				{
					assignee:
						value.assignee === undefined ? defaultAssignee : value.assignee,
					estimate: null,
					dueDate: null,
					priority: value.priority,
					labelIds: value.labelIds,
					description: value.description,
					cycleId: destination?.kind === "cycle" ? destination.id : null,
					moduleId: destination?.kind === "module" ? destination.id : null,
				},
			);
			if (!extra) return;

			const keepOpen = createAnother;
			// The next item starts from the template's text again.
			const freshDescription = templateOf(value.templateId)?.description ?? "";
			const setText = (title: string, description: string) => {
				// Focus first, since the description editor ignores a new value
				// while it has focus.
				formElement.current
					?.querySelector<HTMLInputElement>('input[name="title"]')
					?.focus();
				form.setFieldValue("title", title, { dontValidate: true });
				form.setFieldValue("description", description, { dontValidate: true });
				saveCreateIssueDraft(
					params,
					form.state.values,
					templateOf(form.state.values.templateId),
				);
			};
			// Clear right away so text typed while the create runs starts the
			// next item.
			if (keepOpen) setText("", freshDescription);

			try {
				const res = await orpc.issue.create({
					title: value.title,
					description: extra.description ?? value.description,
					state: stateId,
					type: value.type || undefined,
					priority: extra.priority ?? value.priority,
					assignee: extra.assignee ?? value.assignee,
					parentId: params.parentId,
					cycleId:
						extra.cycleId ??
						(destination?.kind === "cycle" ? destination.id : undefined),
					moduleId:
						extra.moduleId ??
						(destination?.kind === "module" ? destination.id : undefined),
					dueDate: extra.dueDate,
					estimate: extra.estimate,
					labelIds: [
						...new Set([...value.labelIds, ...(extra.labelIds ?? [])]),
					],
					customFields: fieldValues,
					fixReleaseIds,
					workspaceId: params.workspaceId,
					projectId: params.projectId,
				});
				toast({
					type: "success",
					description: `Work item "${res.title}" created.`,
					action: {
						label: "Open",
						onAction: () => {
							closeCreateIssueDialog();
							navigate({
								to: "/$id/browse/$issueId",
								params: { id: params.workspaceId, issueId: res.id },
							});
						},
					},
				});
				queryClient.invalidateQueries({
					queryKey: ["issues", params.projectId],
				});
				queryClient.invalidateQueries({ queryKey: ["my-issues"] });
				if (destination?.kind === "cycle") {
					invalidateCycles(queryClient, params.projectId);
				}
				if (destination?.kind === "module") {
					for (const queryKey of moduleQueryKeys(params.projectId)) {
						queryClient.invalidateQueries({ queryKey });
					}
				}
				if (!keepOpen) {
					deleteCreateIssueDraft(params);
					closeCreateIssueDialog();
				}
			} catch (e) {
				if (keepOpen) {
					const { title, description } = form.state.values;
					const typed = description === freshDescription ? "" : description;
					setText(
						[value.title, title].filter(Boolean).join(" "),
						[value.description, typed].filter(Boolean).join("\n\n"),
					);
				}
				toastError(e);
			}
		},
	});

	const applyTemplate = (next: IssueTemplate | null) => {
		const values = form.state.values;
		const previous = templateOf(values.templateId);
		const change = switchDraftTemplate(values, previous, next);
		setFieldValues((current) =>
			switchTemplateFieldValues(
				current,
				previous?.customFields ?? {},
				next?.customFields ?? {},
			),
		);
		for (const [name, value] of Object.entries(change)) {
			form.setFieldValue(name as keyof CreateIssueDraft, value as never, {
				dontValidate: true,
			});
		}
	};

	// A fresh draft starts from its type's template once the templates load.
	useEffect(() => {
		if (
			!templates ||
			types.length === 0 ||
			form.state.values.templateId !== undefined
		)
			return;
		applyTemplate(
			defaultTemplateFor(templates, typeOrDefault(form.state.values.type)),
		);
	});

	const changeType = (type: string) => {
		if (!templates) return;
		if (templateOf(form.state.values.templateId)?.type === type) return;
		applyTemplate(defaultTemplateFor(templates, type));
	};

	const pickTemplate = (id: string) => {
		const next = templateOf(id);
		applyTemplate(next);
		if (next && next.type !== typeOrDefault(form.state.values.type)) {
			form.setFieldValue("type", next.type, { dontValidate: true });
		}
	};

	// The keyboard can submit while the disabled button can't.
	const submit = () => {
		if (!form.state.isSubmitting) form.handleSubmit();
	};

	return (
		<form
			ref={formElement}
			onSubmit={(e) => {
				e.preventDefault();
				submit();
			}}
		>
			<FieldGroup>
				<form.AppField
					name="title"
					children={(field) => <field.TextField label="Title" />}
				/>
				{templates && templates.length > 0 && (
					<form.Field
						name="templateId"
						children={(field) => (
							<Field>
								<FieldLabel>Template</FieldLabel>
								<Select
									items={[
										{ value: NO_TEMPLATE, label: "No template" },
										...templates.map((template) => ({
											value: template.id,
											label: template.name,
										})),
									]}
									value={field.state.value ?? NO_TEMPLATE}
									onValueChange={(id) => pickTemplate(id as string)}
								>
									<SelectTrigger className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value={NO_TEMPLATE}>No template</SelectItem>
										{templates.map((template) => (
											<SelectItem key={template.id} value={template.id}>
												{template.name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
						)}
					/>
				)}
				<form.AppField
					name="description"
					children={(field) => (
						<Field>
							<div id={descriptionLabel} className="text-xs font-medium">
								Description
							</div>
							<RichTextEditor
								aria-labelledby={descriptionLabel}
								aria-describedby={descriptionHint}
								value={field.state.value}
								mentions={{ members: members ?? [], currentUserId: undefined }}
								className="rounded-md border border-input px-2.5 py-1.5 focus-within:border-ring"
								onChange={field.handleChange}
								onSubmit={submit}
							/>
							<p id={descriptionHint} className="text-xs text-muted-foreground">
								Type / for commands
							</p>
						</Field>
					)}
				/>
				<form.AppField
					name="type"
					children={(field) => (
						<field.SelectField
							label="Type"
							items={issueTypeItems(types)}
							emptyValue={types[0]?.name}
							onChange={changeType}
						/>
					)}
				/>
				<form.AppField
					name="priority"
					children={(field) => (
						<field.SelectField label="Priority" items={ISSUE_PRIORITY_ITEMS} />
					)}
				/>
				{labels && labels.length > 0 && (
					<form.Field
						name="labelIds"
						children={(field) => (
							<Field>
								{/* A FieldLabel would name the popup's search input "Labels". */}
								<div className="text-xs font-medium text-foreground">
									Labels
								</div>
								<LabelSelect
									value={field.state.value}
									labels={labels}
									className="w-full"
									onChange={field.handleChange}
								/>
							</Field>
						)}
					/>
				)}
				{releases && releaseOptions(releases, fixReleaseIds).length > 0 && (
					<Field>
						{/* A FieldLabel would name the popup's search input. */}
						<div className="text-xs font-medium text-foreground">
							Fix release
						</div>
						<ReleaseSelect
							label="Fix release"
							value={fixReleaseIds}
							releases={releases}
							className="w-full"
							onChange={setFixReleaseIds}
						/>
					</Field>
				)}
				<form.AppField
					name="assignee"
					children={(field) => (
						<Field>
							{/* A FieldLabel would name the popup's search input "Assignee". */}
							<div className="text-xs font-medium text-foreground">
								Assignee
							</div>
							<AssigneeSelect
								value={
									field.state.value === undefined
										? defaultAssignee
										: field.state.value
								}
								members={members ?? []}
								className="w-full"
								offerSelf
								onChange={field.handleChange}
							/>
						</Field>
					)}
				/>
				{customFields && customFields.length > 0 && (
					<Collapsible className="group/more">
						<CollapsibleTrigger
							render={
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="w-fit px-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
								/>
							}
						>
							More fields
							{Object.keys(fieldValues).length > 0 &&
								` (${Object.keys(fieldValues).length} set)`}
							<HugeiconsIcon
								icon={ArrowDown01Icon}
								className="transition-transform duration-200 ease-out motion-reduce:transition-none group-data-open/more:rotate-180"
							/>
						</CollapsibleTrigger>
						<CollapsibleContent>
							<FieldGroup className="pt-2">
								{customFields.map((field) => (
									<Field key={field.id}>
										{/* A FieldLabel would name a picker's search input. */}
										<div className="text-xs font-medium text-foreground">
											{field.name}
										</div>
										<CustomFieldControl
											field={field}
											value={fieldValues[field.id] ?? null}
											members={members ?? []}
											variant="form"
											onChange={(value) =>
												setFieldValues((current) =>
													mergeCustomFieldValues(current, {
														[field.id]: value,
													}),
												)
											}
										/>
									</Field>
								))}
							</FieldGroup>
						</CollapsibleContent>
					</Collapsible>
				)}
			</FieldGroup>
			<div className="mt-4 flex items-center gap-2">
				<form.AppForm>
					<form.SubscribeButton label="Create work item" className="mt-0" />
				</form.AppForm>
				<label className="mx-2 flex items-center gap-2 text-xs font-medium">
					Create another
					<Switch
						checked={createAnother}
						onCheckedChange={onCreateAnotherChange}
					/>
				</label>
				<form.Subscribe
					selector={(state) => ({
						hasDraft: !isEmptyCreateIssueDraft(
							state.values,
							templateOf(state.values.templateId),
						),
						isSubmitting: state.isSubmitting,
					})}
				>
					{({ hasDraft, isSubmitting }) =>
						hasDraft && (
							<Button
								type="button"
								variant="ghost"
								disabled={isSubmitting}
								onClick={() => {
									deleteCreateIssueDraft(params);
									onDiscard();
								}}
							>
								Discard draft
							</Button>
						)
					}
				</form.Subscribe>
			</div>
		</form>
	);
}
