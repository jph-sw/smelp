import { Link } from "@tanstack/react-router";
import {
	COLUMN_LABELS,
	OPTIONAL_COLUMNS,
	WorkItemTable,
} from "#/components/search/work-item-table";
import { Checkbox } from "#/components/ui/checkbox";
import { Label } from "#/components/ui/label";
import { isSourceComplete, SelectField, SourceFields } from "./source-fields";
import type {
	GadgetConfigFormProps,
	GadgetDefinition,
	GadgetViewProps,
} from "./types";

const LIMITS = [5, 10, 15, 20, 30, 50].map((limit) => ({
	value: String(limit),
	label: `${limit} rows`,
}));

function WorkItemsConfigForm({
	workspaceId,
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"workItems">) {
	return (
		<div className="flex flex-col gap-4">
			<SourceFields
				workspaceId={workspaceId}
				value={value}
				onChange={onChange}
				disabled={disabled}
			/>
			<SelectField
				label="Rows"
				items={LIMITS}
				value={String(value.limit)}
				disabled={disabled}
				onChange={(next) => onChange({ ...value, limit: Number(next) })}
			/>
			<fieldset className="flex flex-col gap-2">
				<legend className="mb-1.5 text-sm font-medium">
					Columns besides key and title
				</legend>
				{OPTIONAL_COLUMNS.map((column) => (
					<Label key={column} className="flex items-center gap-2 font-normal">
						<Checkbox
							checked={value.columns.includes(column)}
							disabled={disabled}
							onCheckedChange={(checked) =>
								onChange({
									...value,
									columns: OPTIONAL_COLUMNS.filter((shown) =>
										shown === column
											? checked === true
											: value.columns.includes(shown),
									),
								})
							}
						/>
						{COLUMN_LABELS[column]}
					</Label>
				))}
			</fieldset>
		</div>
	);
}

function WorkItemsView({
	workspaceId,
	config,
	data,
}: GadgetViewProps<"workItems">) {
	const status =
		data.items.length === 0
			? "No work items match."
			: data.total > data.items.length
				? `${data.items.length} of ${data.total >= 50 ? "50+" : data.total}`
				: data.items.length === 1
					? "1 work item"
					: `${data.items.length} work items`;
	return (
		<div className="flex min-h-0 flex-col gap-2">
			{data.items.length > 0 && (
				<WorkItemTable
					workspaceId={workspaceId}
					rows={data.items}
					columns={config.columns}
				/>
			)}
			<p className="flex flex-wrap items-center justify-between gap-x-3 text-xs text-muted-foreground">
				<span>{status}</span>
				<Link
					to="/$id/search"
					params={{ id: workspaceId }}
					search={{ q: data.query }}
					className="underline-offset-3 hover:underline"
				>
					Open in search
				</Link>
			</p>
		</div>
	);
}

export const workItemsGadget: GadgetDefinition<"workItems"> = {
	label: "Work items",
	description: "A list of the work items a search finds.",
	defaultTitle: "Work items",
	defaultConfig: () => ({
		query: "",
		savedSearchId: null,
		limit: 10,
		columns: ["state", "assignee"],
	}),
	isComplete: isSourceComplete,
	ConfigForm: WorkItemsConfigForm,
	View: WorkItemsView,
};
