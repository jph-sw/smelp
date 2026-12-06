import { Link } from "@tanstack/react-router";
import { ActivityEventRow } from "#/components/activity/activity-event-row";
import { Checkbox } from "#/components/ui/checkbox";
import { Label } from "#/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { useGadgetProjects } from "./project-select";
import type {
	GadgetConfigFormProps,
	GadgetDefinition,
	GadgetViewProps,
} from "./types";
import { GadgetUnavailable } from "./unavailable";

const LIMITS = [5, 10, 20, 30, 50].map((limit) => ({
	value: String(limit),
	label: `${limit} events`,
}));

const MAX_PROJECTS = 20;

function ActivityConfigForm({
	workspaceId,
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"activity">) {
	const projects = useGadgetProjects(workspaceId);
	const chosen = new Set(value.projectIds);
	return (
		<div className="flex flex-col gap-4">
			<fieldset className="flex flex-col gap-2">
				<legend className="mb-1.5 text-sm font-medium">
					Projects (none means all)
				</legend>
				{projects.map((project) => (
					<Label
						key={project.value}
						className="flex items-center gap-2 font-normal"
					>
						<Checkbox
							checked={chosen.has(project.value)}
							disabled={
								disabled ||
								(!chosen.has(project.value) && chosen.size >= MAX_PROJECTS)
							}
							onCheckedChange={(checked) =>
								onChange({
									...value,
									projectIds: projects
										.map((item) => item.value)
										.filter((id) =>
											id === project.value ? checked === true : chosen.has(id),
										),
								})
							}
						/>
						{project.label}
					</Label>
				))}
			</fieldset>
			<div className="flex flex-col gap-1.5">
				<span className="text-sm font-medium">Events</span>
				<Select
					items={LIMITS}
					value={String(value.limit)}
					disabled={disabled}
					onValueChange={(next) =>
						next != null && onChange({ ...value, limit: Number(next) })
					}
				>
					<SelectTrigger aria-label="Events" className="w-full">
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
		</div>
	);
}

function ActivityView({ workspaceId, data }: GadgetViewProps<"activity">) {
	if (!data.available) return <GadgetUnavailable message={data.message} />;
	return (
		<div className="flex min-h-0 flex-col gap-2">
			{data.events.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					Nothing has happened here yet that you can see.
				</p>
			) : (
				<ol>
					{data.events.map((event) => (
						<ActivityEventRow
							key={event.id}
							event={event}
							workspaceId={workspaceId}
						/>
					))}
				</ol>
			)}
			<p className="flex flex-wrap items-center justify-between gap-x-3 text-xs text-muted-foreground">
				<span>
					{data.hidden === 1
						? "1 chosen project isn't available to you."
						: data.hidden > 1
							? `${data.hidden} chosen projects aren't available to you.`
							: null}
				</span>
				{data.more && (
					<Link
						to="/$id/settings/workspace/activity"
						params={{ id: workspaceId }}
						className="underline-offset-3 hover:underline"
					>
						All activity
					</Link>
				)}
			</p>
		</div>
	);
}

export const activityGadget: GadgetDefinition<"activity"> = {
	label: "Activity",
	description: "The newest activity in some projects, or in all of them.",
	defaultTitle: "Activity",
	defaultConfig: () => ({ projectIds: [], limit: 10 }),
	isComplete: () => true,
	ConfigForm: ActivityConfigForm,
	View: ActivityView,
};
