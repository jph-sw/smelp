import { Link } from "@tanstack/react-router";
import { IssuesByProject } from "#/components/my-work";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { localDay } from "#/lib/due-date";
import type {
	GadgetConfigFormProps,
	GadgetDefinition,
	GadgetViewProps,
} from "./types";

const LIMITS = [5, 10, 20, 30, 50].map((limit) => ({
	value: String(limit),
	label: `${limit} items`,
}));

function MyWorkConfigForm({
	value,
	onChange,
	disabled,
}: GadgetConfigFormProps<"myWork">) {
	return (
		<div className="flex flex-col gap-1.5">
			<span className="text-sm font-medium">Items</span>
			<Select
				items={LIMITS}
				value={String(value.limit)}
				disabled={disabled}
				onValueChange={(next) =>
					next != null && onChange({ ...value, limit: Number(next) })
				}
			>
				<SelectTrigger aria-label="Items" className="w-full">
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
	);
}

function MyWorkView({ workspaceId, data }: GadgetViewProps<"myWork">) {
	return (
		<div className="flex min-h-0 flex-col gap-2">
			<IssuesByProject
				workspaceId={workspaceId}
				issues={data.items}
				empty="Nothing open is assigned to you."
				today={localDay()}
			/>
			{data.more && (
				<Link
					to="/$id"
					params={{ id: workspaceId }}
					className="self-end text-xs text-muted-foreground underline-offset-3 hover:underline"
				>
					All of my work
				</Link>
			)}
		</div>
	);
}

export const myWorkGadget: GadgetDefinition<"myWork"> = {
	label: "My work",
	description: "Open items assigned to whoever is looking.",
	defaultTitle: "My work",
	defaultConfig: () => ({ limit: 10 }),
	isComplete: () => true,
	ConfigForm: MyWorkConfigForm,
	View: MyWorkView,
};
