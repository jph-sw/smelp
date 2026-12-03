import { Search01Icon, UserIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProjectMember } from "@smelp/db";
import { cn, initials } from "#/lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import {
	SelectContent,
	SelectEmpty,
	SelectInput,
	SelectItem,
	SelectItemIcon,
	SelectItemText,
	SelectList,
} from "../ui/select";

export function NobodyAvatar({ className }: { className?: string }) {
	return (
		<span
			className={cn(
				"flex size-6 shrink-0 items-center justify-center rounded-full border border-dashed border-muted-foreground/60 bg-background text-muted-foreground",
				className,
			)}
		>
			<HugeiconsIcon icon={UserIcon} aria-hidden className="size-3.5" />
		</span>
	);
}

export function MemberAvatar({
	member,
	className,
}: {
	member: Pick<ProjectMember, "displayName" | "image">;
	className?: string;
}) {
	return (
		<Avatar size="sm" className={className}>
			<AvatarImage src={member.image ?? undefined} alt="" />
			<AvatarFallback>{initials(member.displayName)}</AvatarFallback>
		</Avatar>
	);
}

export function sortMembers(
	members: ProjectMember[],
	currentUserId: string | undefined,
) {
	return [...members].sort(
		(a, b) =>
			Number(b.userId === currentUserId) - Number(a.userId === currentUserId) ||
			a.displayName.localeCompare(b.displayName),
	);
}

export function peopleListItems(
	people: ProjectMember[],
	unassignedValue?: string,
	noneLabel = "Unassigned",
) {
	return [
		...(unassignedValue === undefined
			? []
			: [{ value: unassignedValue, label: noneLabel }]),
		...people.map((member) => ({
			value: member.userId,
			label: member.displayName,
			keywords: [member.fullName, member.email].filter((word): word is string =>
				Boolean(word),
			),
		})),
	];
}

export function UnassignedOption({
	value,
	label = "Unassigned",
}: {
	value: string;
	label?: string;
}) {
	return (
		<SelectItem value={value} label={label}>
			<SelectItemIcon>
				<NobodyAvatar />
			</SelectItemIcon>
			<SelectItemText className="min-w-0 flex-1 truncate" />
		</SelectItem>
	);
}

export function MemberOption({
	member,
	isCurrentUser,
}: {
	member: ProjectMember;
	isCurrentUser: boolean;
}) {
	return (
		<SelectItem value={member.userId} label={member.displayName}>
			<SelectItemIcon>
				<MemberAvatar member={member} />
			</SelectItemIcon>
			<span className="min-w-0 flex-1 py-1">
				<span className="flex min-w-0 gap-1">
					<SelectItemText className="truncate" />
					{isCurrentUser && (
						<span className="shrink-0 text-muted-foreground">(you)</span>
					)}
				</span>
				<span className="block truncate text-xs text-muted-foreground">
					{member.email}
				</span>
			</span>
		</SelectItem>
	);
}

export function PeopleContent({
	people,
	unassignedValue,
	noneLabel,
	currentUserId,
	emptyLabel = "No people found.",
}: {
	people: ProjectMember[];
	unassignedValue?: string;
	noneLabel?: string;
	currentUserId?: string;
	emptyLabel?: string;
}) {
	const memberById = new Map(people.map((member) => [member.userId, member]));

	return (
		<SelectContent className="w-72 data-[presentation=sheet]:h-[70dvh] data-[presentation=sheet]:w-full">
			<div className="flex items-center gap-2 border-b px-2 pb-1">
				<HugeiconsIcon
					icon={Search01Icon}
					aria-hidden
					className="size-4 shrink-0 text-muted-foreground"
				/>
				<SelectInput aria-label="Search people" placeholder="Search people…" />
			</div>
			<SelectEmpty>{emptyLabel}</SelectEmpty>
			<SelectList className="pt-1">
				{(state) =>
					(state.items as { value: string }[]).map((item) => {
						if (
							unassignedValue !== undefined &&
							item.value === unassignedValue
						) {
							return (
								<UnassignedOption
									key={item.value}
									value={unassignedValue}
									label={noneLabel}
								/>
							);
						}
						const member = memberById.get(item.value);
						return member ? (
							<MemberOption
								key={member.userId}
								member={member}
								isCurrentUser={member.userId === currentUserId}
							/>
						) : null;
					})
				}
			</SelectList>
		</SelectContent>
	);
}
