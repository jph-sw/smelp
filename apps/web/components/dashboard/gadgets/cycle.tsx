import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BurnupChart } from "#/components/cycle/cycle-burnup";
import {
	CycleProgress,
	CycleStatusBadge,
} from "#/components/cycle/cycle-parts";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { cyclesQueryOptions, formatRange } from "#/lib/data/cycle";
import { formatPoints, roundPoints } from "#/lib/points";
import { ProjectSelect } from "./project-select";
import type {
	GadgetConfigFormProps,
	GadgetDefinition,
	GadgetViewProps,
} from "./types";
import { GadgetUnavailable } from "./unavailable";

const CURRENT = { value: "current", label: "The current cycle" };

function CycleConfigForm({
	workspaceId,
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"cycle">) {
	const { data: cycles = [] } = useQuery({
		...cyclesQueryOptions({ projectId: value.projectId }),
		enabled: value.projectId !== "",
	});
	// Newest first: the cycle someone wants is rarely the oldest.
	const items = [
		CURRENT,
		...[...cycles].reverse().map((cycle) => ({
			value: cycle.id,
			label: `${cycle.name} (${formatRange(cycle)})`,
		})),
	];
	return (
		<div className="flex flex-col gap-4">
			<ProjectSelect
				workspaceId={workspaceId}
				value={value.projectId}
				disabled={disabled}
				onChange={(projectId) =>
					onChange({ ...value, projectId, cycleId: "current" })
				}
			/>
			<div className="flex flex-col gap-1.5">
				<span className="text-sm font-medium">Cycle</span>
				<Select
					items={items}
					value={value.cycleId}
					disabled={disabled || value.projectId === ""}
					onValueChange={(next) =>
						next != null && onChange({ ...value, cycleId: next })
					}
				>
					<SelectTrigger aria-label="Cycle" className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{items.map((item) => (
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

function CycleView({ workspaceId, data }: GadgetViewProps<"cycle">) {
	if (!data.available) return <GadgetUnavailable message={data.message} />;
	const { cycle, burnup, project } = data;
	if (!cycle || !burnup) {
		return (
			<GadgetUnavailable message={`No cycle is running in ${project.name}.`} />
		);
	}
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<Link
					to="/$id/projects/$projectId/cycles/$cycleId"
					params={{ id: workspaceId, projectId: project.id, cycleId: cycle.id }}
					className="truncate text-sm font-medium underline-offset-3 hover:underline"
				>
					{cycle.name}
				</Link>
				<CycleStatusBadge status={cycle.status} />
				<span className="text-xs text-muted-foreground">
					{formatRange(cycle)}
				</span>
			</div>
			<CycleProgress progress={cycle.progress} showLegend />
			{cycle.velocity && (
				<p className="text-xs text-muted-foreground">
					Committed {formatPoints(cycle.velocity.committed.points)} (
					{cycle.velocity.committed.items} items), completed{" "}
					{roundPoints(cycle.velocity.completed.points)} (
					{cycle.velocity.completed.items} items).
				</p>
			)}
			{burnup.days.length > 0 ? (
				<BurnupChart cycle={cycle} data={burnup} />
			) : (
				<p className="text-xs text-muted-foreground">
					The burn-up starts when the cycle does.
				</p>
			)}
		</div>
	);
}

export const cycleGadget: GadgetDefinition<"cycle"> = {
	label: "Cycle",
	description: "A cycle's progress and burn-up, or whichever cycle is running.",
	defaultTitle: "Current cycle",
	defaultConfig: () => ({ projectId: "", cycleId: "current" }),
	isComplete: (config) => config.projectId !== "",
	ConfigForm: CycleConfigForm,
	View: CycleView,
};
