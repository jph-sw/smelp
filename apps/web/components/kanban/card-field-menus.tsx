import type { IssueCard, ProjectMember } from "@smelp/db";
import {
	MenuCheckboxItem,
	type MenuController,
	MenuItemIndicator,
} from "@ui-sdk/react/menu";
import { type Label, useSetIssueLabels } from "#/lib/data/label";
import {
	ISSUE_PRIORITIES,
	ISSUE_PRIORITY_INFO,
	type IssuePriority,
	isIssuePriority,
} from "#/lib/issue-priorities";
import { IssuePriorityIcon } from "../issue/issue-priority-icon";
import { LabelDot } from "../label/label-chips";
import {
	MemberAvatar,
	NobodyAvatar,
	sortMembers,
} from "../people/people-picker";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
} from "../ui/dropdown-menu";

export type CardField = "assignee" | "priority" | "labels";
export type CardFieldMenus = Record<CardField, MenuController<string>>;

const UNASSIGNED = "unassigned";

type Card = IssueCard & { labelIds?: string[] };

// The board's assignee, priority and labels menus, one of each for every card.
// A and P and L open them against the focused card, with its key as payload.
export function CardFieldMenus({
	menus,
	issue,
	members,
	labels,
	currentUserId,
	onChange,
}: {
	menus: CardFieldMenus;
	issue: (id: string) => Card | undefined;
	members: ProjectMember[];
	labels: Label[];
	currentUserId?: string;
	onChange: (
		id: string,
		changes: { assignee?: string | null; priority?: IssuePriority },
	) => void;
}) {
	const people = sortMembers(members, currentUserId);
	return (
		<>
			<DropdownMenu controller={menus.assignee}>
				<DropdownMenuContent
					align="start"
					className="max-h-(--available-height) min-w-56 overflow-y-auto"
				>
					{({ payload }) => {
						const card =
							typeof payload === "string" ? issue(payload) : undefined;
						if (!card) return null;
						return (
							<DropdownMenuGroup>
								<DropdownMenuLabel>Assign {card.id} to</DropdownMenuLabel>
								<DropdownMenuRadioGroup
									value={card.assignee ?? UNASSIGNED}
									onValueChange={(next) => {
										const assignee = next === UNASSIGNED ? null : String(next);
										if (assignee !== card.assignee) {
											onChange(card.id, { assignee });
										}
									}}
								>
									<DropdownMenuRadioItem
										value={UNASSIGNED}
										label="Unassigned"
										closeOnSelect
									>
										<NobodyAvatar className="size-5" />
										Unassigned
									</DropdownMenuRadioItem>
									{people.map((member) => (
										<DropdownMenuRadioItem
											key={member.userId}
											value={member.userId}
											label={member.displayName}
											closeOnSelect
										>
											<MemberAvatar
												member={member}
												className="size-5 text-[0.625rem]"
											/>
											<span className="min-w-0 flex-1 truncate">
												{member.displayName}
												{member.userId === currentUserId && (
													<span className="text-muted-foreground"> (you)</span>
												)}
											</span>
										</DropdownMenuRadioItem>
									))}
								</DropdownMenuRadioGroup>
							</DropdownMenuGroup>
						);
					}}
				</DropdownMenuContent>
			</DropdownMenu>
			<DropdownMenu controller={menus.priority}>
				<DropdownMenuContent align="start" className="min-w-48">
					{({ payload }) => {
						const card =
							typeof payload === "string" ? issue(payload) : undefined;
						if (!card) return null;
						return (
							<DropdownMenuGroup>
								<DropdownMenuLabel>Priority of {card.id}</DropdownMenuLabel>
								<DropdownMenuRadioGroup
									value={card.priority}
									onValueChange={(next) => {
										if (next !== card.priority && isIssuePriority(next)) {
											onChange(card.id, { priority: next });
										}
									}}
								>
									{ISSUE_PRIORITIES.map((priority) => (
										<DropdownMenuRadioItem
											key={priority}
											value={priority}
											label={ISSUE_PRIORITY_INFO[priority].label}
											closeOnSelect
										>
											<IssuePriorityIcon priority={priority} />
											{ISSUE_PRIORITY_INFO[priority].label}
										</DropdownMenuRadioItem>
									))}
								</DropdownMenuRadioGroup>
							</DropdownMenuGroup>
						);
					}}
				</DropdownMenuContent>
			</DropdownMenu>
			<DropdownMenu controller={menus.labels}>
				<DropdownMenuContent
					align="start"
					className="max-h-(--available-height) min-w-56 overflow-y-auto"
				>
					{({ payload }) => {
						const card =
							typeof payload === "string" ? issue(payload) : undefined;
						if (!card) return null;
						return <LabelItems card={card} labels={labels} />;
					}}
				</DropdownMenuContent>
			</DropdownMenu>
		</>
	);
}

// Labels stay open as they toggle, so several can change in one go.
function LabelItems({ card, labels }: { card: Card; labels: Label[] }) {
	const { mutate: setLabels } = useSetIssueLabels({
		issueId: card.id,
		projectId: card.projectId,
	});
	const value = card.labelIds ?? [];
	return (
		<DropdownMenuGroup>
			<DropdownMenuLabel>Labels of {card.id}</DropdownMenuLabel>
			{labels.length === 0 && (
				<p className="px-2 py-1.5 text-sm text-muted-foreground">
					No labels yet
				</p>
			)}
			{labels.map((label) => (
				<MenuCheckboxItem
					key={label.id}
					value={label.id}
					label={label.name}
					checked={value.includes(label.id)}
					onCheckedChange={(checked) =>
						setLabels(
							checked
								? [...value, label.id]
								: value.filter((id) => id !== label.id),
						)
					}
				>
					<LabelDot color={label.color} className="size-2.5" />
					<span className="min-w-0 flex-1 truncate">{label.name}</span>
					<MenuItemIndicator />
				</MenuCheckboxItem>
			))}
		</DropdownMenuGroup>
	);
}
