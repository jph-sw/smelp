import { Delete02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProjectMember } from "@smelp/db";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { CustomFieldControl } from "#/components/issue/custom-field-control";
import { ISSUE_PRIORITY_ITEMS } from "#/components/issue/issue-priority-icon";
import {
	issueTypeItems,
	useIssueTypes,
} from "#/components/issue/issue-type-icon";
import { LabelSelect } from "#/components/issue/label-select";
import { ArchivedBanner } from "#/components/project/archived-banner";
import { RichTextEditor } from "#/components/rich-text/rich-text-editor";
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
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectItemIcon,
	SelectTrigger,
	SelectValueWithIcon,
} from "#/components/ui/select";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	type CustomField,
	customFieldsQueryOptions,
	mergeCustomFieldValues,
} from "#/lib/data/custom-field";
import {
	createIssueTemplate,
	deleteIssueTemplate,
	type IssueTemplate,
	invalidateIssueTemplates,
	issueTemplatesQueryOptions,
	updateIssueTemplate,
} from "#/lib/data/issue-template";
import { issueTypesQueryOptions } from "#/lib/data/issue-type";
import { type Label, labelsQueryOptions } from "#/lib/data/label";
import {
	ensureProjectAccessData,
	projectMembersQueryOptions,
	useProjectAccess,
} from "#/lib/data/project-members";
import { toastError } from "#/lib/errors";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/projects/$projectId/templates",
)({
	component: RouteComponent,
	loader: ({ context: { queryClient }, params: { projectId } }) =>
		Promise.all([
			queryClient.ensureQueryData(issueTemplatesQueryOptions({ projectId })),
			queryClient.ensureQueryData(issueTypesQueryOptions({ projectId })),
			queryClient.ensureQueryData(labelsQueryOptions({ projectId })),
			queryClient.ensureQueryData(customFieldsQueryOptions({ projectId })),
			queryClient.ensureQueryData(projectMembersQueryOptions({ projectId })),
			ensureProjectAccessData(queryClient, projectId),
		]),
});

function ItemSelect<T extends string>({
	label,
	items,
	value,
	onChange,
}: {
	label: string;
	items: { label: string; value: T; icon?: React.ReactNode }[];
	value: T;
	onChange: (value: T) => void;
}) {
	return (
		<Select
			items={items}
			value={value}
			onValueChange={(next) => onChange(next as T)}
		>
			<SelectTrigger aria-label={label} className="w-36">
				<SelectValueWithIcon
					icon={items.find((item) => item.value === value)?.icon}
				/>
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.icon && <SelectItemIcon>{item.icon}</SelectItemIcon>}
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function DeleteTemplateButton({
	template,
	onDelete,
}: {
	template: IssueTemplate;
	onDelete: () => Promise<unknown>;
}) {
	return (
		<AlertDialog pendingAnnouncement="Deleting template">
			<AlertDialogTrigger
				aria-label={`Delete ${template.name}`}
				render={<Button variant="ghost" size="icon" />}
			>
				<HugeiconsIcon icon={Delete02Icon} />
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete "{template.name}"?</AlertDialogTitle>
					<AlertDialogDescription>
						New work items can no longer start from it. Items already created
						from it stay as they are.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						// onError already reports the failure.
						action={() => onDelete().catch(() => {})}
					>
						Delete template
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

// Each control saves on its own, like the work item sidebar, and sends the
// template's whole set of values, which replaces the old one.
function TemplateFields({
	template,
	fields,
	members,
	onChange,
}: {
	template: IssueTemplate;
	fields: CustomField[];
	members: ProjectMember[];
	onChange: (customFields: IssueTemplate["customFields"]) => void;
}) {
	if (fields.length === 0) return null;
	return (
		<fieldset className="flex flex-col gap-1">
			<legend className="mb-1 text-xs font-medium text-muted-foreground">
				Field values
			</legend>
			<div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
				{fields.map((field) => (
					<div key={field.id} className="flex min-w-0 items-center gap-2">
						<span className="w-28 shrink-0 truncate text-sm text-muted-foreground">
							{field.name}
						</span>
						<div className="flex min-w-0 flex-1 items-center">
							<CustomFieldControl
								field={field}
								value={template.customFields[field.id] ?? null}
								members={members}
								variant="quiet"
								onChange={(value) =>
									onChange(
										mergeCustomFieldValues(template.customFields, {
											[field.id]: value,
										}),
									)
								}
							/>
						</div>
					</div>
				))}
			</div>
		</fieldset>
	);
}

function TemplateCard({
	template,
	labels,
	fields,
	members,
	onUpdate,
	onDelete,
}: {
	template: IssueTemplate;
	labels: Label[];
	fields: CustomField[];
	members: ProjectMember[];
	onUpdate: (
		change: Partial<
			Pick<
				IssueTemplate,
				| "name"
				| "type"
				| "description"
				| "priority"
				| "labelIds"
				| "customFields"
			>
		>,
		onError?: () => void,
	) => void;
	onDelete: () => Promise<unknown>;
}) {
	const typeItems = issueTypeItems(useIssueTypes(template.projectId));
	return (
		<li className="flex flex-col gap-3 rounded-md border p-3">
			<div className="flex flex-wrap items-center gap-2">
				<Input
					aria-label={`${template.name} name`}
					className="min-w-32 flex-1 sm:w-56 sm:flex-none"
					maxLength={60}
					defaultValue={template.name}
					key={template.name}
					onBlur={(event) => {
						const input = event.target;
						const name = input.value.trim();
						if (!name) {
							input.value = template.name;
						} else if (name !== template.name) {
							onUpdate({ name }, () => {
								input.value = template.name;
							});
						}
					}}
				/>
				<ItemSelect
					label={`${template.name} type`}
					items={typeItems}
					value={template.type}
					onChange={(type) => onUpdate({ type })}
				/>
				<ItemSelect
					label={`${template.name} priority`}
					items={ISSUE_PRIORITY_ITEMS}
					value={template.priority}
					onChange={(priority) => onUpdate({ priority })}
				/>
				{labels.length > 0 && (
					<LabelSelect
						value={template.labelIds}
						labels={labels}
						className="min-w-36 flex-1 sm:flex-none"
						onChange={(labelIds) => onUpdate({ labelIds })}
					/>
				)}
				<div className="ml-auto">
					<DeleteTemplateButton template={template} onDelete={onDelete} />
				</div>
			</div>
			<RichTextEditor
				value={template.description}
				aria-label={`${template.name} description`}
				placeholder="What a new item starts with, like Steps / Expected / Actual"
				className="min-h-16 rounded-md border border-input px-2.5 py-1.5 focus-within:border-ring"
				onCommit={(description) => onUpdate({ description })}
			/>
			<TemplateFields
				template={template}
				fields={fields}
				members={members}
				onChange={(customFields) => onUpdate({ customFields })}
			/>
		</li>
	);
}

function TemplateList({ templates }: { templates: IssueTemplate[] }) {
	return (
		<ul className="flex flex-col gap-2">
			{templates.map((template) => (
				<li key={template.id} className="text-sm">
					{template.name}{" "}
					<span className="text-muted-foreground">({template.type})</span>
				</li>
			))}
		</ul>
	);
}

function RouteComponent() {
	usePageTitle("Project templates");
	const { projectId } = Route.useParams();
	const queryClient = useQueryClient();
	const { data: templates } = useSuspenseQuery(
		issueTemplatesQueryOptions({ projectId }),
	);
	const { data: labels } = useSuspenseQuery(labelsQueryOptions({ projectId }));
	const { data: fields } = useSuspenseQuery(
		customFieldsQueryOptions({ projectId }),
	);
	const { data: members } = useSuspenseQuery(
		projectMembersQueryOptions({ projectId }),
	);
	const { canManage, isArchived } = useProjectAccess(projectId);

	const [newName, setNewName] = useState("");
	const types = useIssueTypes(projectId);
	// A new template is for bugs unless someone picks another type.
	const [pickedType, setNewType] = useState<string | null>(null);
	const newType =
		pickedType ??
		(types.find((type) => type.kind === "bug") ?? types[0])?.name ??
		"";

	const options = {
		onSettled: () => invalidateIssueTemplates(queryClient, projectId),
		onError: (e: Error) => toastError(e),
	};
	const update = useMutation({ mutationFn: updateIssueTemplate, ...options });
	const remove = useMutation({ mutationFn: deleteIssueTemplate, ...options });
	const create = useMutation({
		mutationFn: createIssueTemplate,
		...options,
		onSuccess: () => setNewName(""),
	});

	if (!canManage) {
		return (
			<p className="text-sm text-muted-foreground">
				Only project admins can change templates.
			</p>
		);
	}

	if (isArchived) {
		return (
			<div className="flex flex-col gap-6">
				<h1 className="text-lg font-medium">Templates</h1>
				<ArchivedBanner />
				<TemplateList templates={templates} />
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-col gap-1">
				<h1 className="text-lg font-medium">Templates</h1>
				<p className="text-sm text-muted-foreground">
					Start new work items with a description, priority, labels and field
					values already filled in. Choosing a type in the create dialog picks
					the first template of that type, by name.
				</p>
			</div>
			{templates.length === 0 ? (
				<p className="text-sm text-muted-foreground">No templates yet.</p>
			) : (
				<ul className="flex flex-col gap-3">
					{templates.map((template) => (
						<TemplateCard
							key={template.id}
							template={template}
							labels={labels}
							fields={fields}
							members={members}
							onUpdate={(change, onError) =>
								update.mutate({ id: template.id, ...change }, { onError })
							}
							onDelete={() => remove.mutateAsync({ id: template.id })}
						/>
					))}
				</ul>
			)}
			<form
				className="flex flex-wrap items-center gap-2 border-t pt-4"
				onSubmit={(event) => {
					event.preventDefault();
					if (newName.trim()) {
						create.mutate({ projectId, name: newName, type: newType });
					}
				}}
			>
				<Input
					aria-label="New template name"
					placeholder="New template name"
					className="min-w-32 flex-1 sm:w-56 sm:flex-none"
					maxLength={60}
					value={newName}
					onValueChange={(value) => setNewName(value)}
				/>
				<ItemSelect
					label="New template type"
					items={issueTypeItems(types)}
					value={newType}
					onChange={setNewType}
				/>
				<Button type="submit" disabled={!newName.trim() || create.isPending}>
					Add template
				</Button>
			</form>
		</div>
	);
}
