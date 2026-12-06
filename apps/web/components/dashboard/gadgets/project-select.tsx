import { useQuery } from "@tanstack/react-query";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { projectsQueryOptions } from "#/lib/data/project";

/** The workspace's projects the viewer can read, for a gadget's settings. */
export function useGadgetProjects(workspaceId: string) {
	const { data: projects = [] } = useQuery(
		projectsQueryOptions({ workspaceId }),
	);
	return projects.map((project) => ({
		value: project.id,
		label: project.name,
	}));
}

export function ProjectSelect({
	workspaceId,
	value,
	onChange,
	disabled,
}: {
	workspaceId: string;
	value: string;
	onChange: (projectId: string) => void;
	disabled?: boolean;
}) {
	const projects = useGadgetProjects(workspaceId);
	return (
		<div className="flex flex-col gap-1.5">
			<span className="text-sm font-medium">Project</span>
			<Select
				items={projects}
				value={value === "" ? null : value}
				placeholder="Choose a project"
				disabled={disabled}
				onValueChange={(next) => next != null && onChange(next)}
			>
				<SelectTrigger aria-label="Project" className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{projects.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}
