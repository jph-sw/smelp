import { Label } from "#/components/ui/label";
import { Switch } from "#/components/ui/switch";
import { formatShortDay } from "#/lib/day";
import { GadgetFooter } from "./group-fields";
import { isSourceComplete, SourceFields } from "./source-fields";
import type {
	GadgetConfigFormProps,
	GadgetDefinition,
	GadgetViewProps,
} from "./types";

function CountConfigForm({
	workspaceId,
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"count">) {
	return (
		<div className="flex flex-col gap-4">
			<SourceFields
				workspaceId={workspaceId}
				value={value}
				onChange={onChange}
				disabled={disabled}
				placeholder="type:bug is:open"
			/>
			<Label className="flex items-center gap-2 font-normal">
				<Switch
					checked={value.compare}
					disabled={disabled}
					onCheckedChange={(compare) => onChange({ ...value, compare })}
				/>
				Show how many were created in the last 7 days
			</Label>
		</div>
	);
}

function CountView({ workspaceId, data }: GadgetViewProps<"count">) {
	return (
		<div className="flex min-h-0 flex-1 flex-col justify-between gap-2">
			<div className="flex flex-col gap-1">
				<p className="text-4xl font-semibold tabular-nums">{data.total}</p>
				{data.createdThisWeek !== null && (
					<p className="text-sm text-muted-foreground">
						<span className="font-medium text-foreground tabular-nums">
							{data.createdThisWeek}
						</span>{" "}
						created since {formatShortDay(data.weekStart)}
					</p>
				)}
			</div>
			<GadgetFooter workspaceId={workspaceId} query={data.query}>
				{data.total === 1 ? "work item" : "work items"}
			</GadgetFooter>
		</div>
	);
}

export const countGadget: GadgetDefinition<"count"> = {
	label: "Count",
	description: "How many work items a search finds, as one number.",
	defaultTitle: "Count",
	defaultConfig: () => ({ query: "", savedSearchId: null, compare: true }),
	isComplete: isSourceComplete,
	ConfigForm: CountConfigForm,
	View: CountView,
};
