import { ChevronUpIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProjectMember } from "@smelp/db";
import type { ReactNode } from "react";
import type { GroupBy, IssueGroup } from "#/lib/board-grouping";
import type { IssuePriority } from "#/lib/issue-priorities";
import { initials } from "#/lib/utils";
import { IssuePriorityIcon } from "../issue/issue-priority-icon";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { Button } from "../ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../ui/collapsible";

/**
 * A group's name, with the person's avatar when the group is an assignee or a
 * person field, or the priority's icon.
 */
export function GroupLabel({
	group,
	groupBy,
	member,
}: {
	group: IssueGroup;
	groupBy: GroupBy;
	member?: ProjectMember;
}) {
	return (
		<span className="flex min-w-0 items-center gap-2">
			{member && (
				<Avatar size="sm">
					<AvatarImage src={member.image ?? undefined} alt="" />
					<AvatarFallback>{initials(member.displayName)}</AvatarFallback>
				</Avatar>
			)}
			{groupBy === "priority" && group.value && (
				<IssuePriorityIcon priority={group.value as IssuePriority} />
			)}
			<span className="truncate">{group.label}</span>
		</span>
	);
}

/** One group's row of state columns on the board, which folds away. */
export function Swimlane({
	label,
	name,
	count,
	open,
	onOpenChange,
	children,
}: {
	label: ReactNode;
	/** The group's name as text, for the toggle's accessible name. */
	name: string;
	count: number;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
}) {
	return (
		<Collapsible
			open={open}
			onOpenChange={(next) => onOpenChange(next)}
			className="group/lane"
			render={<section aria-label={name} />}
		>
			<div className="sticky start-0 flex w-fit max-w-[calc(100vw-2rem)] items-center gap-2 py-1 text-sm font-medium">
				<CollapsibleTrigger
					render={<Button variant="ghost" size="icon-sm" />}
					aria-label={`${open ? "Collapse" : "Expand"} ${name}`}
				>
					<HugeiconsIcon
						icon={ChevronUpIcon}
						className="rotate-90 transition-transform duration-200 ease-out motion-reduce:transition-none group-data-open/lane:rotate-180"
					/>
				</CollapsibleTrigger>
				{label}
				<span className="shrink-0 text-muted-foreground tabular-nums">
					{count}
				</span>
			</div>
			<CollapsibleContent>{children}</CollapsibleContent>
		</Collapsible>
	);
}
