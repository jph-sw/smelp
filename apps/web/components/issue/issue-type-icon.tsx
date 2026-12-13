import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
	issueTypesQueryOptions,
	workspaceIssueTypesQueryOptions,
} from "#/lib/data/issue-type";
import { type IssueTypeRow, issueTypeInfo } from "#/lib/issue-types";
import { cn } from "#/lib/utils";

const NONE: IssueTypeRow[] = [];

/** A project's types, in its order, or none while they load. */
export function useIssueTypes(projectId: string) {
	return useQuery(issueTypesQueryOptions({ projectId })).data ?? NONE;
}

// One query covers every project in the workspace, so a list mixing projects
// draws each item's type without a request per project.
function useTypesOfProject(projectId: string) {
	const { id: workspaceId = "" } = useParams({ strict: false });
	const { data = NONE } = useQuery({
		...workspaceIssueTypesQueryOptions({ workspaceId }),
		enabled: workspaceId !== "",
	});
	return data.filter((type) => type.projectId === projectId);
}

export function IssueTypeIcon({
	type,
	projectId,
	className,
}: {
	type: string;
	projectId: string;
	className?: string;
}) {
	const info = issueTypeInfo(useTypesOfProject(projectId), type);
	return (
		<span
			role="img"
			aria-label={info.label}
			title={info.label}
			className={cn("inline-flex shrink-0", info.className, className)}
		>
			<HugeiconsIcon icon={info.icon} aria-hidden className="size-4" />
		</span>
	);
}

/** A project's types as select items, each with its icon. */
export function issueTypeItems(types: readonly IssueTypeRow[]) {
	return types.map((type) => {
		const info = issueTypeInfo(types, type.name);
		return {
			label: type.name,
			value: type.name,
			icon: (
				<HugeiconsIcon
					icon={info.icon}
					className={cn("size-4 shrink-0", info.className)}
				/>
			),
		};
	});
}
