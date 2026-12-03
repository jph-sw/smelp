import type { ProjectMember } from "@smelp/db";
import { useSuspenseQuery } from "@tanstack/react-query";
import type { SelectController } from "@ui-sdk/react/select";
import { useRef } from "react";
import { currentUserQueryOptions } from "#/lib/auth";
import { cn } from "#/lib/utils";
import {
	MemberAvatar,
	NobodyAvatar,
	PeopleContent,
	peopleListItems,
	sortMembers,
} from "../people/people-picker";
import { Button } from "../ui/button";
import { Select, SelectTrigger } from "../ui/select";

const UNASSIGNED = "unassigned";

export function AssigneeSelect({
	value,
	members,
	disabled,
	className,
	offerSelf,
	selfClassName,
	nameClassName,
	label = "Assignee",
	noneLabel = "Unassigned",
	controller,
	onChange,
}: {
	value: string | null;
	members: ProjectMember[];
	disabled?: boolean;
	className?: string;
	offerSelf?: boolean;
	/** Classes for the "Assign to me" link. */
	selfClassName?: string;
	/** Classes for the assignee's name next to the avatar. */
	nameClassName?: string;
	label?: string;
	noneLabel?: string;
	/** Opens the picker from elsewhere, like a shortcut. */
	controller?: SelectController<string>;
	onChange: (value: string | null) => void;
}) {
	const { data: user } = useSuspenseQuery(currentUserQueryOptions);
	const buttonRef = useRef<HTMLButtonElement>(null);

	const people = sortMembers(members, user?.id);
	const memberById = new Map(members.map((member) => [member.userId, member]));
	const labelOf = (id: string) =>
		id === UNASSIGNED
			? noneLabel
			: (memberById.get(id)?.displayName ?? "Former member");
	const selected = value === null ? undefined : memberById.get(value);
	const canTakeOver =
		offerSelf && user && value !== user.id && memberById.has(user.id);
	const displayLabel = labelOf(value ?? UNASSIGNED);

	return (
		<>
			<Select
				modal={false}
				presentation="auto"
				disabled={disabled}
				items={peopleListItems(people, UNASSIGNED, noneLabel)}
				value={value ?? UNASSIGNED}
				onValueChange={(next) =>
					next != null && onChange(next === UNASSIGNED ? null : next)
				}
				itemToLabel={labelOf}
				controller={controller}
			>
				<SelectTrigger
					ref={buttonRef}
					aria-label={`${label}: ${displayLabel}`}
					className={cn("min-w-0", className)}
				>
					<span aria-hidden className="flex shrink-0">
						{selected ? (
							<MemberAvatar
								member={selected}
								className="size-5 text-[0.625rem]"
							/>
						) : (
							<NobodyAvatar className="size-5" />
						)}
					</span>
					<span
						className={cn("min-w-0 flex-1 truncate text-start", nameClassName)}
					>
						<span className="sr-only">{label}: </span>
						{displayLabel}
					</span>
				</SelectTrigger>
				<PeopleContent
					people={people}
					unassignedValue={UNASSIGNED}
					noneLabel={noneLabel}
					currentUserId={user?.id}
				/>
			</Select>
			{canTakeOver && (
				<Button
					type="button"
					variant="link"
					size="xs"
					className={cn("w-fit shrink-0", selfClassName)}
					onClick={() => {
						onChange(user.id);
						// This link unmounts once you're the assignee, which drops focus to the body.
						buttonRef.current?.focus();
					}}
				>
					Assign to me
				</Button>
			)}
		</>
	);
}
