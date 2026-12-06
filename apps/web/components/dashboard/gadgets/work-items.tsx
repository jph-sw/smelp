import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	COLUMN_LABELS,
	OPTIONAL_COLUMNS,
	WorkItemTable,
} from "#/components/search/work-item-table";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { savedSearchesQueryOptions } from "#/lib/data/saved-search";
import type {
	GadgetConfigFormProps,
	GadgetDefinition,
	GadgetViewProps,
} from "./types";

const LIMITS = [5, 10, 15, 20, 30, 50].map((limit) => ({
	value: String(limit),
	label: `${limit} rows`,
}));

const SOURCES = [
	{ value: "query", label: "A search query" },
	{ value: "saved", label: "A saved search" },
];

function WorkItemsConfigForm({
	workspaceId,
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"workItems">) {
	const { data: savedSearches = [] } = useQuery(
		savedSearchesQueryOptions({ workspaceId }),
	);
	const source = value.savedSearchId === null ? "query" : "saved";
	const savedItems = savedSearches.map((search) => ({
		value: search.id,
		label: search.name,
	}));
	return (
		<div className="flex flex-col gap-4">
			{savedItems.length > 0 && (
				<div className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Show</span>
					<Select
						items={SOURCES}
						value={source}
						disabled={disabled}
						onValueChange={(next) =>
							onChange({
								...value,
								savedSearchId:
									next === "saved"
										? (value.savedSearchId ?? savedItems[0]?.value ?? null)
										: null,
							})
						}
					>
						<SelectTrigger aria-label="Show" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{SOURCES.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			)}
			{source === "saved" ? (
				<div className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Saved search</span>
					<Select
						items={savedItems}
						value={value.savedSearchId}
						disabled={disabled}
						onValueChange={(next) =>
							next != null && onChange({ ...value, savedSearchId: next })
						}
					>
						<SelectTrigger aria-label="Saved search" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{savedItems.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			) : (
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="gadget-query">Search query</Label>
					<Input
						id="gadget-query"
						maxLength={200}
						placeholder="assignee:me is:open"
						className="font-mono text-sm"
						disabled={disabled}
						value={value.query}
						onValueChange={(query) => onChange({ ...value, query })}
					/>
				</div>
			)}
			<div className="flex flex-col gap-1.5">
				<span className="text-sm font-medium">Rows</span>
				<Select
					items={LIMITS}
					value={String(value.limit)}
					disabled={disabled}
					onValueChange={(next) =>
						next != null && onChange({ ...value, limit: Number(next) })
					}
				>
					<SelectTrigger aria-label="Rows" className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{LIMITS.map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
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
	isComplete: (config) =>
		config.savedSearchId !== null || config.query.trim() !== "",
	ConfigForm: WorkItemsConfigForm,
	View: WorkItemsView,
};
