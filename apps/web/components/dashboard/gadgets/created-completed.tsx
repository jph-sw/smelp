import { Link } from "@tanstack/react-router";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { formatShortDay } from "#/lib/day";
import { ProjectSelect } from "./project-select";
import type {
	GadgetConfigFormProps,
	GadgetDefinition,
	GadgetViewProps,
} from "./types";
import { GadgetUnavailable } from "./unavailable";

const PERIODS = [
	{ value: "30", label: "Last 30 days, per day" },
	{ value: "90", label: "Last 90 days, per week" },
];

const HEIGHT = 100;

function CreatedCompletedConfigForm({
	workspaceId,
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"createdCompleted">) {
	return (
		<div className="flex flex-col gap-4">
			<ProjectSelect
				workspaceId={workspaceId}
				value={value.projectId}
				disabled={disabled}
				onChange={(projectId) => onChange({ ...value, projectId })}
			/>
			<div className="flex flex-col gap-1.5">
				<span className="text-sm font-medium">Period</span>
				<Select
					items={PERIODS}
					value={String(value.days)}
					disabled={disabled}
					onValueChange={(next) =>
						next != null &&
						onChange({ ...value, days: next === "30" ? 30 : 90 })
					}
				>
					<SelectTrigger aria-label="Period" className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{PERIODS.map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
		</div>
	);
}

function LineKey({ className }: { className: string }) {
	return (
		<svg width="16" height="8" aria-hidden="true" className={className}>
			<line
				x1="0"
				x2="16"
				y1="4"
				y2="4"
				stroke="currentColor"
				strokeWidth="2"
			/>
		</svg>
	);
}

function CreatedCompletedView({
	workspaceId,
	config,
	data,
}: GadgetViewProps<"createdCompleted">) {
	if (!data.available) return <GadgetUnavailable message={data.message} />;
	const { points, totals, bucket } = data;
	const first = points[0];
	const last = points.at(-1);
	const max = Math.max(
		1,
		...points.map((point) => Math.max(point.created, point.completed)),
	);
	const width = Math.max(points.length - 1, 1);
	const y = (value: number) => HEIGHT - (value / max) * HEIGHT;
	const line = (values: number[]) =>
		values
			.map((value, i) => `${i === 0 ? "M" : "L"}${i} ${y(value)}`)
			.join(" ");
	const per = bucket === "day" ? "Day" : "Week";

	return (
		<figure className="flex flex-col gap-2">
			<figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
				<span className="flex items-center gap-1.5">
					<LineKey className="text-muted-foreground" />
					Created{" "}
					<span className="font-medium text-foreground tabular-nums">
						{totals.created}
					</span>
				</span>
				<span className="flex items-center gap-1.5">
					<LineKey className="text-primary" />
					Completed{" "}
					<span className="font-medium text-foreground tabular-nums">
						{totals.completed}
					</span>
				</span>
				<Link
					to="/$id/projects/$projectId/insights"
					params={{ id: workspaceId, projectId: data.project.id }}
					search={{ days: config.days }}
					className="ms-auto underline-offset-3 hover:underline"
				>
					{data.project.name} insights
				</Link>
			</figcaption>
			<ul className="sr-only">
				{points.map((point) => (
					<li key={point.start}>
						{per} of {formatShortDay(point.start)}: {point.created} created,{" "}
						{point.completed} completed
					</li>
				))}
			</ul>
			<svg
				aria-hidden="true"
				viewBox={`0 0 ${width} ${HEIGHT}`}
				preserveAspectRatio="none"
				className="h-32 w-full overflow-visible"
			>
				<g fill="none" strokeLinejoin="round" strokeLinecap="round">
					<line
						x1="0"
						x2={width}
						y1={HEIGHT}
						y2={HEIGHT}
						stroke="var(--border)"
						strokeWidth="1"
						vectorEffect="non-scaling-stroke"
					/>
					<path
						d={line(points.map((point) => point.created))}
						stroke="var(--muted-foreground)"
						strokeWidth="2"
						vectorEffect="non-scaling-stroke"
					/>
					<path
						d={line(points.map((point) => point.completed))}
						stroke="var(--primary)"
						strokeWidth="2"
						vectorEffect="non-scaling-stroke"
					/>
				</g>
				{points.map((point, i) => (
					<rect
						key={point.start}
						x={i - 0.5}
						width="1"
						y="0"
						height={HEIGHT}
						fill="transparent"
					>
						<title>
							{`${per} of ${formatShortDay(point.start)}: ${point.created} created, ${point.completed} completed`}
						</title>
					</rect>
				))}
			</svg>
			{first && last && (
				<div className="flex justify-between text-[11px] text-muted-foreground">
					<span>{formatShortDay(first.start)}</span>
					<span>{formatShortDay(last.start)}</span>
				</div>
			)}
		</figure>
	);
}

export const createdCompletedGadget: GadgetDefinition<"createdCompleted"> = {
	label: "Created vs completed",
	description: "Items created and items completed in a project over time.",
	defaultTitle: "Created vs completed",
	defaultConfig: () => ({ projectId: "", days: 30 }),
	isComplete: (config) => config.projectId !== "",
	ConfigForm: CreatedCompletedConfigForm,
	View: CreatedCompletedView,
};
