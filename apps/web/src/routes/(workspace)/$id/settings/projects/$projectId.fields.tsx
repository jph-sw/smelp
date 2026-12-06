import {
	ArrowDown01Icon,
	ArrowUp01Icon,
	Cancel01Icon,
	Delete02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { CustomFieldType } from "@smelp/db";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ArchivedBanner } from "#/components/project/archived-banner";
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
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	CUSTOM_FIELD_TYPE_ITEMS,
	type CustomField,
	createCustomField,
	customFieldsQueryOptions,
	customFieldTypeLabel,
	deleteCustomField,
	hasOptions,
	invalidateCustomFields,
	reorderCustomFields,
	updateCustomField,
} from "#/lib/data/custom-field";
import {
	ensureProjectAccessData,
	useProjectAccess,
} from "#/lib/data/project-members";
import { toastError } from "#/lib/errors";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/projects/$projectId/fields",
)({
	component: RouteComponent,
	loader: ({ context: { queryClient }, params: { projectId } }) =>
		Promise.all([
			queryClient.ensureQueryData(customFieldsQueryOptions({ projectId })),
			ensureProjectAccessData(queryClient, projectId),
		]),
});

type Options = CustomField["options"];
type SaveOptions = (options: { id?: string; name: string }[]) => void;

function DeleteFieldButton({
	field,
	onDelete,
}: {
	field: CustomField;
	onDelete: () => Promise<unknown>;
}) {
	const count = field.valueCount;
	return (
		<AlertDialog pendingAnnouncement="Deleting field">
			<AlertDialogTrigger
				aria-label={`Delete ${field.name}`}
				render={<Button variant="ghost" size="icon" />}
			>
				<HugeiconsIcon icon={Delete02Icon} />
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete "{field.name}"?</AlertDialogTitle>
					<AlertDialogDescription>
						{count === 0
							? "No work item has a value for it yet."
							: `${count} work ${count === 1 ? "item has a value" : "items have values"} for it, and ${count === 1 ? "that value is" : "those values are"} deleted with it.`}{" "}
						This can't be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						// onError already reports the failure.
						action={() => onDelete().catch(() => {})}
					>
						Delete field
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function RemoveOptionButton({
	field,
	option,
	disabled,
	onRemove,
}: {
	field: CustomField;
	option: Options[number];
	disabled: boolean;
	onRemove: () => void;
}) {
	const count = field.optionCounts[option.id] ?? 0;
	const items = `${count} work ${count === 1 ? "item uses" : "items use"} it`;
	return (
		<AlertDialog>
			<AlertDialogTrigger
				aria-label={`Remove option ${option.name} from ${field.name}`}
				disabled={disabled}
				render={<Button variant="ghost" size="icon" />}
			>
				<HugeiconsIcon icon={Cancel01Icon} />
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						Remove "{option.name}" from {field.name}?
					</AlertDialogTitle>
					<AlertDialogDescription>
						{count === 0
							? "No work item uses it."
							: `${items}, and ${count === 1 ? "it loses" : "they lose"} this choice.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction variant="destructive" action={onRemove}>
						Remove option
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

// Every change sends the whole list back with the ids it keeps, so a renamed
// option stays the same choice for the items that picked it.
function OptionsEditor({
	field,
	onSave,
	disabled,
}: {
	field: CustomField;
	onSave: SaveOptions;
	disabled: boolean;
}) {
	const [newOption, setNewOption] = useState("");
	const options: Options = field.options;

	return (
		<div className="flex flex-col gap-2 pl-2 sm:pl-20">
			{options.length > 0 && (
				<ul className="flex flex-col gap-1">
					{options.map((option) => (
						<li key={option.id} className="flex items-center gap-1">
							<Input
								aria-label={`${field.name} option ${option.name}`}
								className="min-w-32 flex-1 sm:w-48 sm:flex-none"
								maxLength={64}
								defaultValue={option.name}
								key={option.name}
								onBlur={(event) => {
									const name = event.target.value.trim();
									if (!name) {
										event.target.value = option.name;
									} else if (name !== option.name) {
										onSave(
											options.map((o) =>
												o.id === option.id ? { ...o, name } : o,
											),
										);
									}
								}}
							/>
							<RemoveOptionButton
								field={field}
								option={option}
								disabled={disabled}
								onRemove={() =>
									onSave(options.filter((o) => o.id !== option.id))
								}
							/>
						</li>
					))}
				</ul>
			)}
			<form
				className="flex items-center gap-2"
				onSubmit={(event) => {
					event.preventDefault();
					const name = newOption.trim();
					if (!name) return;
					onSave([...options, { name }]);
					setNewOption("");
				}}
			>
				<Input
					aria-label={`New option for ${field.name}`}
					placeholder="New option"
					className="min-w-32 flex-1 sm:w-48 sm:flex-none"
					maxLength={64}
					value={newOption}
					onValueChange={(value) => setNewOption(value)}
				/>
				<Button
					type="submit"
					variant="outline"
					disabled={!newOption.trim() || disabled}
				>
					Add option
				</Button>
			</form>
		</div>
	);
}

function FieldList({ fields }: { fields: CustomField[] }) {
	return (
		<ul className="flex flex-col gap-2">
			{fields.map((field) => (
				<li key={field.id} className="flex items-center gap-2 text-sm">
					{field.name}
					<span className="text-muted-foreground">
						{customFieldTypeLabel(field.type)}
					</span>
				</li>
			))}
		</ul>
	);
}

function RouteComponent() {
	usePageTitle("Project fields");
	const { projectId } = Route.useParams();
	const queryClient = useQueryClient();
	const { data: fields } = useSuspenseQuery(
		customFieldsQueryOptions({ projectId }),
	);
	const { canManage, isArchived } = useProjectAccess(projectId);

	const [newName, setNewName] = useState("");
	const [newType, setNewType] = useState<CustomFieldType>("text");

	const options = {
		onSettled: () => invalidateCustomFields(queryClient, projectId),
		onError: (e: Error) => toastError(e),
	};
	const update = useMutation({ mutationFn: updateCustomField, ...options });
	const remove = useMutation({ mutationFn: deleteCustomField, ...options });
	const reorder = useMutation({ mutationFn: reorderCustomFields, ...options });
	const create = useMutation({
		mutationFn: createCustomField,
		...options,
		onSuccess: () => setNewName(""),
	});

	if (!canManage) {
		return (
			<p className="text-sm text-muted-foreground">
				Only project admins can change fields.
			</p>
		);
	}

	if (isArchived) {
		return (
			<div className="flex flex-col gap-6">
				<h1 className="text-lg font-medium">Fields</h1>
				<ArchivedBanner />
				<FieldList fields={fields} />
			</div>
		);
	}

	const move = (index: number, offset: number) => {
		const fieldIds = fields.map((field) => field.id);
		const [moved] = fieldIds.splice(index, 1);
		if (moved === undefined) return;
		fieldIds.splice(index + offset, 0, moved);
		reorder.mutate({ projectId, fieldIds });
	};

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-col gap-1">
				<h1 className="text-lg font-medium">Fields</h1>
				<p className="text-sm text-muted-foreground">
					Add your own properties to this project's work items, like a customer
					or an environment. A field's type can't change once it's added.
				</p>
			</div>
			{fields.length === 0 ? (
				<p className="text-sm text-muted-foreground">No fields yet.</p>
			) : (
				<ul className="flex flex-col gap-3">
					{fields.map((field, index) => (
						<li
							key={field.id}
							className="flex flex-col gap-2 max-sm:rounded-lg max-sm:border max-sm:p-2"
						>
							<div className="flex flex-wrap items-center gap-2">
								<div className="flex">
									<Button
										variant="ghost"
										size="icon"
										aria-label={`Move ${field.name} up`}
										disabled={index === 0 || reorder.isPending}
										onClick={() => move(index, -1)}
									>
										<HugeiconsIcon icon={ArrowUp01Icon} />
									</Button>
									<Button
										variant="ghost"
										size="icon"
										aria-label={`Move ${field.name} down`}
										disabled={index === fields.length - 1 || reorder.isPending}
										onClick={() => move(index, 1)}
									>
										<HugeiconsIcon icon={ArrowDown01Icon} />
									</Button>
								</div>
								<Input
									aria-label={`${field.name} name`}
									className="min-w-32 flex-1 sm:w-56 sm:flex-none"
									maxLength={64}
									defaultValue={field.name}
									key={field.name}
									onBlur={(event) => {
										const input = event.target;
										const name = input.value.trim();
										if (!name) {
											input.value = field.name;
										} else if (name !== field.name) {
											update.mutate(
												{ id: field.id, name },
												{
													onError: () => {
														input.value = field.name;
													},
												},
											);
										}
									}}
								/>
								<span className="w-28 text-sm text-muted-foreground">
									{customFieldTypeLabel(field.type)}
								</span>
								<DeleteFieldButton
									field={field}
									onDelete={() => remove.mutateAsync({ id: field.id })}
								/>
							</div>
							{hasOptions(field.type) && (
								<OptionsEditor
									field={field}
									disabled={update.isPending}
									onSave={(next) =>
										update.mutate({ id: field.id, options: next })
									}
								/>
							)}
						</li>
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
					aria-label="New field name"
					placeholder="New field name"
					className="min-w-32 flex-1 sm:w-56 sm:flex-none"
					maxLength={64}
					value={newName}
					onValueChange={(value) => setNewName(value)}
				/>
				<Select
					items={CUSTOM_FIELD_TYPE_ITEMS}
					value={newType}
					onValueChange={(next) => next && setNewType(next as CustomFieldType)}
				>
					<SelectTrigger aria-label="New field type" className="w-36">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{CUSTOM_FIELD_TYPE_ITEMS.map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Button type="submit" disabled={!newName.trim() || create.isPending}>
					Add field
				</Button>
			</form>
		</div>
	);
}
