import type { GroupValue } from "@smelp/api";
import { useNavigate } from "@tanstack/react-router";
import { BAR_LIST_ROW, BarList } from "#/components/charts/bar-list";
import { Donut } from "#/components/charts/donut";
import {
	foldRest,
	OTHER_COLOR,
	SERIES_COUNT,
	seriesColor,
} from "#/components/charts/series";
import {
	DrillLink,
	drillQuery,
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

const CHARTS = [
	{ value: "donut" as const, label: "Donut" },
	{ value: "bar" as const, label: "Bars" },
];

// Bars name each value on its own row, so they can show more than a donut has colours.
const MAX_BARS = 12;

function BreakdownConfigForm({
	workspaceId,
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"breakdown">) {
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
				label="Group by"
				items={GROUP_FIELD_ITEMS}
				value={value.groupBy}
				disabled={disabled}
				onChange={(groupBy) => onChange({ ...value, groupBy })}
			/>
			<SelectField
				label="Chart"
				items={CHARTS}
				value={value.chart}
				disabled={disabled}
				onChange={(chart) => onChange({ ...value, chart })}
			/>
		</div>
	);
}

type Segment = GroupValue & { count: number };

const percent = (count: number, total: number) =>
	total === 0 ? "0%" : `${Math.round((count / total) * 100)}%`;

function BreakdownView({
	workspaceId,
	config,
	data,
}: GadgetViewProps<"breakdown">) {
	const navigate = useNavigate();
	const field = groupFieldLabel(config.groupBy).toLowerCase();
	if (data.segments.length === 0) {
		return (
			<div className="flex min-h-0 flex-1 flex-col justify-between gap-2">
				<p className="text-sm text-muted-foreground">No work items match.</p>
				<GadgetFooter workspaceId={workspaceId} query={data.query} />
			</div>
		);
	}
	// Segments can add up to more than the total: an item with two labels counts under each.
	const sum = data.segments.reduce((all, s) => all + s.count, 0);
	const keep = config.chart === "donut" ? SERIES_COUNT : MAX_BARS;
	const { kept, other, otherItems } = foldRest<Segment>(data.segments, keep);
	const linkLabel = (segment: Segment) =>
		`${valueLabel(segment)}: ${itemCount(segment.count)}, open in search`;
	const footer = (
		<GadgetFooter workspaceId={workspaceId} query={data.query}>
			{itemCount(data.total)} by {field}
		</GadgetFooter>
	);

	if (config.chart === "bar") {
		const rows = [
			...kept.map((segment, n) => ({
				key: `${n}:${segment.key ?? ""}`,
				label: valueLabel(segment),
				muted: segment.key === null,
				value: segment.count,
				detail: segment.count,
				segment,
			})),
			...(other > 0
				? [
						{
							key: "other",
							label: `${otherItems} more`,
							muted: true,
							value: other,
							detail: other,
							segment: null,
						},
					]
				: []),
		];
		return (
			<div className="flex min-h-0 flex-1 flex-col justify-between gap-3">
				<BarList
					rows={rows}
					wrap={(row, content) => {
						const segment = rows.find((r) => r.key === row.key)?.segment;
						return segment ? (
							<DrillLink
								workspaceId={workspaceId}
								query={data.query}
								values={[segment]}
								label={linkLabel(segment)}
								className={`${BAR_LIST_ROW} rounded-sm hover:bg-accent`}
							>
								{content}
							</DrillLink>
						) : (
							<span className={BAR_LIST_ROW}>{content}</span>
						);
					}}
				/>
				{footer}
			</div>
		);
	}

	const segments = [
		...kept.map((segment, n) => ({
			key: `${n}:${segment.key ?? ""}`,
			label: valueLabel(segment),
			value: segment.count,
			color: seriesColor(n),
			segment: segment as Segment | null,
		})),
		...(other > 0
			? [
					{
						key: "other",
						label: `${otherItems} more`,
						value: other,
						color: OTHER_COLOR,
						segment: null,
					},
				]
			: []),
	];
	return (
		<div className="flex min-h-0 flex-1 flex-col justify-between gap-3">
			<div className="flex flex-wrap items-center gap-4">
				<Donut
					total={data.total}
					caption={data.total === 1 ? "item" : "items"}
					segments={segments.map(({ segment, ...rest }) => ({
						...rest,
						onSelect:
							segment?.filter != null
								? () =>
										navigate({
											to: "/$id/search",
											params: { id: workspaceId },
											search: { q: drillQuery(data.query, [segment]) },
										})
								: undefined,
					}))}
				/>
				<ul
					aria-label={`Work items by ${field}`}
					className="flex min-w-40 flex-1 flex-col gap-1 text-sm"
				>
					{segments.map(({ key, label, value, color, segment }) => {
						const content = (
							<>
								<span
									aria-hidden
									className="size-2.5 shrink-0 rounded-[3px]"
									style={{ background: color }}
								/>
								<span className="min-w-0 flex-1 truncate">{label}</span>
								<span className="text-xs text-muted-foreground tabular-nums">
									{value} · {percent(value, sum)}
								</span>
							</>
						);
						const row = "flex items-center gap-2 rounded-sm px-1 py-0.5";
						return (
							<li key={key}>
								{segment ? (
									<DrillLink
										workspaceId={workspaceId}
										query={data.query}
										values={[segment]}
										label={linkLabel(segment)}
										className={`${row} hover:bg-accent`}
									>
										{content}
									</DrillLink>
								) : (
									<span className={`${row} text-muted-foreground`}>
										{content}
									</span>
								)}
							</li>
						);
					})}
				</ul>
			</div>
			{footer}
		</div>
	);
}

export const breakdownGadget: GadgetDefinition<"breakdown"> = {
	label: "Breakdown",
	description:
		"A search's work items counted by state, assignee or another field, as a chart.",
	defaultTitle: "Breakdown",
	defaultConfig: () => ({
		query: "is:open",
		savedSearchId: null,
		groupBy: "assignee",
		chart: "donut",
	}),
	isComplete: isSourceComplete,
	ConfigForm: BreakdownConfigForm,
	View: BreakdownView,
};
