import { Delete02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ISSUE_PRIORITY_ITEMS } from "#/components/issue/issue-priority-icon";
import { ISSUE_TYPE_ITEMS } from "#/components/issue/issue-type-icon";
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
	createIssueTemplate,
	deleteIssueTemplate,
	type IssueTemplate,
	invalidateIssueTemplates,
	issueTemplatesQueryOptions,
	updateIssueTemplate,
} from "#/lib/data/issue-template";
import { type Label, labelsQueryOptions } from "#/lib/data/label";
import {
	ensureProjectAccessData,
	useProjectAccess,
} from "#/lib/data/project-members";
import { toastError } from "#/lib/errors";
import { ISSUE_TYPE_INFO, type IssueType } from "#/lib/issue-types";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/projects/$projectId/templates",
)({
	component: RouteComponent,
	loader: ({ context: { queryClient }, params: { projectId } }) =>
		Promise.all([
			queryClient.ensureQueryData(issueTemplatesQueryOptions({ projectId })),
			queryClient.ensureQueryData(labelsQueryOptions({ projectId })),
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

function TemplateCard({
	template,
	labels,
	onUpdate,
	onDelete,
}: {
	template: IssueTemplate;
	labels: Label[];
	onUpdate: (
		change: Partial<
			Pick<
				IssueTemplate,
				"name" | "type" | "description" | "priority" | "labelIds"
			>
		>,
		onError?: () => void,
	) => void;
	onDelete: () => Promise<unknown>;
}) {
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
					items={ISSUE_TYPE_ITEMS}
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
		</li>
	);
}

function TemplateList({ templates }: { templates: IssueTemplate[] }) {
	return (
		<ul className="flex flex-col gap-2">
			{templates.map((template) => (
				<li key={template.id} className="text-sm">
					{template.name}{" "}
					<span className="text-muted-foreground">
						({ISSUE_TYPE_INFO[template.type].label})
					</span>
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
	const { canManage, isArchived } = useProjectAccess(projectId);

	const [newName, setNewName] = useState("");
	const [newType, setNewType] = useState<IssueType>("bug");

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
					Start new work items with a description, priority and labels already
					filled in. Choosing a type in the create dialog picks the first
					template of that type, by name.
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
					items={ISSUE_TYPE_ITEMS}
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
