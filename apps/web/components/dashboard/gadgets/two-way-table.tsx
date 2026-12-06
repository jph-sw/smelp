import type { GroupValue } from "@smelp/api";
import {
	DrillLink,
	GadgetFooter,
	GROUP_FIELD_ITEMS,
	groupFieldLabel,
	itemCount,
	valueLabel,
} from "./group-fields";
import { isSourceComplete, SelectField, SourceFields } from "./source-fields";
import type {
	GadgetConfigFormProps,
	GadgetDefinition,
	GadgetViewProps,
} from "./types";

const MAX_ROWS = 15;
const MAX_COLUMNS = 8;

function TwoWayTableConfigForm({
	workspaceId,
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"twoWayTable">) {
	return (
		<div className="flex flex-col gap-4">
			<SourceFields
				workspaceId={workspaceId}
				value={value}
				onChange={onChange}
				disabled={disabled}
				placeholder="is:open"
			/>
			<SelectField
				label="Rows"
				items={GROUP_FIELD_ITEMS}
				value={value.rows}
				disabled={disabled}
				onChange={(rows) =>
					onChange({
						...value,
						rows,
						// The two must differ, so picking the other's field swaps them.
						columns: rows === value.columns ? value.rows : value.columns,
					})
				}
			/>
			<SelectField
				label="Columns"
				items={GROUP_FIELD_ITEMS}
				value={value.columns}
				disabled={disabled}
				onChange={(columns) =>
					onChange({
						...value,
						columns,
						rows: columns === value.rows ? value.columns : value.rows,
					})
				}
			/>
		</div>
	);
}

type Axis = { id: string; value: GroupValue; total: number };

// Each distinct value of one side, in the order the API sorted the cells
// (priority urgent first), then by its total.
function axis(
	cells: { row: GroupValue; column: GroupValue; count: number }[],
	side: "row" | "column",
): Axis[] {
	const byId = new Map<string, Axis & { first: number }>();
	cells.forEach((cell, index) => {
		const value = cell[side];
		const id = value.key ?? "\u0000none";
		const found = byId.get(id);
		if (found) found.total += cell.count;
		else byId.set(id, { id, value, total: cell.count, first: index });
	});
	const sorted = [...byId.values()];
	if (sorted.some((a) => a.value.filter?.startsWith("priority:"))) {
		return sorted.sort((a, b) => a.first - b.first);
	}
	return sorted.sort(
		(a, b) => b.total - a.total || a.value.label.localeCompare(b.value.label),
	);
}

function TwoWayTableView({
	workspaceId,
	config,
	data,
}: GadgetViewProps<"twoWayTable">) {
	if (data.cells.length === 0) {
		return (
			<div className="flex min-h-0 flex-1 flex-col justify-between gap-2">
				<p className="text-sm text-muted-foreground">No work items match.</p>
				<GadgetFooter workspaceId={workspaceId} query={data.query} />
			</div>
		);
	}
	const allRows = axis(data.cells, "row");
	const allColumns = axis(data.cells, "column");
	const rows = allRows.slice(0, MAX_ROWS);
	const columns = allColumns.slice(0, MAX_COLUMNS);
	const counts = new Map(
		data.cells.map((cell) => [
			`${cell.row.key ?? "\u0000none"}\u0001${cell.column.key ?? "\u0000none"}`,
			cell.count,
		]),
	);
	const rowField = groupFieldLabel(config.rows);
	const columnField = groupFieldLabel(config.columns);
	const hidden =
		allRows.length - rows.length + (allColumns.length - columns.length);
	return (
		<div className="flex min-h-0 flex-1 flex-col justify-between gap-2">
			<div className="min-h-0 overflow-auto">
				<table className="w-full border-collapse text-sm">
					<caption className="sr-only">
						Work items by {rowField.toLowerCase()} and{" "}
						{columnField.toLowerCase()}
					</caption>
					<thead>
						<tr className="border-b">
							<th
								scope="col"
								className="py-1.5 pe-3 text-start text-xs font-medium text-muted-foreground"
							>
								{rowField} / {columnField}
							</th>
							{columns.map((column) => (
								<th
									key={column.id}
									scope="col"
									className="max-w-28 truncate px-2 py-1.5 text-end text-xs font-medium"
									title={valueLabel(column.value)}
								>
									{valueLabel(column.value)}
								</th>
							))}
							<th
								scope="col"
								className="ps-2 py-1.5 text-end text-xs font-medium text-muted-foreground"
							>
								Total
							</th>
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => (
							<tr key={row.id} className="border-b last:border-0">
								<th
									scope="row"
									className="max-w-40 truncate py-1.5 pe-3 text-start font-normal"
									title={valueLabel(row.value)}
								>
									{valueLabel(row.value)}
								</th>
								{columns.map((column) => {
									const count = counts.get(`${row.id}\u0001${column.id}`) ?? 0;
									return (
										<td key={column.id} className="px-2 py-1.5 text-end">
											{count === 0 ? (
												<span className="text-muted-foreground">0</span>
											) : (
												<DrillLink
													workspaceId={workspaceId}
													query={data.query}
													values={[row.value, column.value]}
													label={`${valueLabel(row.value)}, ${valueLabel(column.value)}: ${itemCount(count)}, open in search`}
													className="tabular-nums underline-offset-3 hover:underline"
												>
													{count}
												</DrillLink>
											)}
										</td>
									);
								})}
								<td className="ps-2 py-1.5 text-end text-muted-foreground tabular-nums">
									{row.total}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<GadgetFooter workspaceId={workspaceId} query={data.query}>
				{itemCount(data.total)}
				{hidden > 0 && ` · ${hidden} smaller rows or columns left out`}
			</GadgetFooter>
		</div>
	);
}

export const twoWayTableGadget: GadgetDefinition<"twoWayTable"> = {
	label: "Two-way table",
	description: "A search's work items counted by two fields, as a table.",
	defaultTitle: "Two-way table",
	defaultConfig: () => ({
		query: "is:open",
		savedSearchId: null,
		rows: "assignee",
		columns: "state",
	}),
	isComplete: (config) =>
		isSourceComplete(config) && config.rows !== config.columns,
	ConfigForm: TwoWayTableConfigForm,
	View: TwoWayTableView,
};
