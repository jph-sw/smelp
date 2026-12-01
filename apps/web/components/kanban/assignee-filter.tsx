import type { ProjectMember } from "@smelp/db";
import { useSuspenseQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "#/lib/auth";
import { UNASSIGNED } from "#/lib/board-filters";
import { cn } from "#/lib/utils";
import {
	MemberAvatar,
	NobodyAvatar,
	PeopleContent,
	peopleListItems,
	sortMembers,
} from "../people/people-picker";
import { Select, SelectTrigger, SelectValue } from "../ui/select";

export function AssigneeFilter({
	value,
	members,
	onChange,
	className,
}: {
	value: string[] | undefined;
	members: ProjectMember[];
	onChange: (value: string[] | undefined) => void;
	className?: string;
}) {
	const { data: user } = useSuspenseQuery(currentUserQueryOptions);

	const people = sortMembers(members, user?.id);
	const memberById = new Map(members.map((member) => [member.userId, member]));
	const labelOf = (id: string) =>
		id === UNASSIGNED
			? "Unassigned"
			: (memberById.get(id)?.displayName ?? "Former member");
	const selected = value ?? [];
	const summary =
		selected.length === 0
			? "Anyone"
			: selected.length === 1
				? labelOf(selected[0])
				: `${labelOf(selected[0])} and ${selected.length - 1} more`;

	return (
		<Select
			multiple
			modal={false}
			presentation="auto"
			items={peopleListItems(people, UNASSIGNED)}
			value={selected}
			onValueChange={(next) => onChange(next.length > 0 ? next : undefined)}
			itemToLabel={labelOf}
		>
			<SelectTrigger
				aria-label={`Assignee: ${summary}`}
				data-active={selected.length > 0 || undefined}
				className={cn("px-2.5 font-normal", className)}
			>
				{selected.length > 0 && (
					<span aria-hidden className="flex shrink-0 -space-x-1.5">
						{selected.slice(0, 3).map((id) => {
							const member = memberById.get(id);
							const ring = "size-5 ring-2 ring-background text-[0.625rem]";
							return member ? (
								<MemberAvatar key={id} member={member} className={ring} />
							) : (
								<NobodyAvatar key={id} className={ring} />
							);
						})}
					</span>
				)}
				<span className="min-w-0 flex-1 truncate text-start">
					<span className="sr-only">Assignee: </span>
					<SelectValue maxLabels={1} className="data-placeholder:text-current">
						{(state) => state.label || "Anyone"}
					</SelectValue>
				</span>
			</SelectTrigger>
			<PeopleContent
				people={people}
				unassignedValue={UNASSIGNED}
				currentUserId={user?.id}
			/>
		</Select>
	);
}
