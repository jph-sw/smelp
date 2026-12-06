import { Link } from "@tanstack/react-router";
import { measuredCycles, VelocityChart } from "#/components/cycle/cycle-parts";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { ProjectSelect } from "./project-select";
import type {
	GadgetConfigFormProps,
	GadgetDefinition,
	GadgetViewProps,
} from "./types";
import { GadgetUnavailable } from "./unavailable";

const COUNTS = [3, 6, 9, 12].map((count) => ({
	value: String(count),
	label: `The last ${count} cycles`,
}));

function VelocityConfigForm({
	workspaceId,
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"velocity">) {
	return (
		<div className="flex flex-col gap-4">
			<ProjectSelect
				workspaceId={workspaceId}
				value={value.projectId}
				disabled={disabled}
				onChange={(projectId) => onChange({ ...value, projectId })}
			/>
			<div className="flex flex-col gap-1.5">
				<span className="text-sm font-medium">Show</span>
				<Select
					items={COUNTS}
					value={String(value.count)}
					disabled={disabled}
					onValueChange={(next) =>
						next != null && onChange({ ...value, count: Number(next) })
					}
				>
					<SelectTrigger aria-label="Show" className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{COUNTS.map((item) => (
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

function VelocityView({
	workspaceId,
	config,
	data,
}: GadgetViewProps<"velocity">) {
	if (!data.available) return <GadgetUnavailable message={data.message} />;
	const measured = measuredCycles(data.cycles);
	return (
		<div className="flex flex-col gap-2">
			{measured.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					No completed cycle with estimated work yet.
				</p>
			) : (
				<VelocityChart cycles={measured} limit={config.count} />
			)}
			<Link
				to="/$id/projects/$projectId/cycles"
				params={{ id: workspaceId, projectId: data.project.id }}
				className="self-end text-xs text-muted-foreground underline-offset-3 hover:underline"
			>
				{data.project.name} cycles
			</Link>
		</div>
	);
}

export const velocityGadget: GadgetDefinition<"velocity"> = {
	label: "Velocity",
	description: "Points committed and completed in a project's last cycles.",
	defaultTitle: "Velocity",
	defaultConfig: () => ({ projectId: "", count: 6 }),
	isComplete: (config) => config.projectId !== "",
	ConfigForm: VelocityConfigForm,
	View: VelocityView,
};
