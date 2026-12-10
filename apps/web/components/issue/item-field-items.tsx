import type { IssueCard, ProjectMember, tables } from "@smelp/db";
import { MenuCheckboxItem, MenuItemIndicator } from "@ui-sdk/react/menu";
import { type Label, useSetIssueLabels } from "#/lib/data/label";
import { useMoveBlocker } from "#/lib/data/state-move-permission";
import { useAllowedStates } from "#/lib/data/state-transitions";
import {
	ISSUE_PRIORITIES,
	ISSUE_PRIORITY_INFO,
	type IssuePriority,
	isIssuePriority,
} from "#/lib/issue-priorities";
import { LabelDot } from "../label/label-chips";
import {
	MemberAvatar,
	NobodyAvatar,
	sortMembers,
} from "../people/people-picker";
import {
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
} from "../ui/dropdown-menu";
import { IssuePriorityIcon } from "./issue-priority-icon";
import { MoveBlockedHint } from "./move-blocked-hint";
import { StateDot } from "./state-dot";

// The menu items that change one field of an item, shared by the board's field
// menus, its move menu and the item context menu.

export type FieldCard = IssueCard & { labelIds?: string[] };

const UNASSIGNED = "unassigned";

export function StateItems({
	value,
	states,
	item,
	onChange,
}: {
	value: string;
	states: tables["state"][];
	/** The item being moved: states its mover may not move it to are disabled. */
	item: Pick<FieldCard, "projectId" | "assignee">;
	onChange: (stateId: string) => void;
}) {
	const blocked = useMoveBlocker(item.projectId);
	// Only the states the project lets the item move to, and its own.
	const allowed = useAllowedStates(states, value);
	return (
		<DropdownMenuRadioGroup
			value={value}
			onValueChange={(next) => {
				if (next !== value) onChange(String(next));
			}}
		>
			{allowed.map((state) => {
				const block = state.id === value ? null : blocked(state, item.assignee);
				return (
					<DropdownMenuRadioItem
						key={state.id}
						value={state.id}
						label={state.name}
						disabled={block !== null}
						title={block?.reason}
						closeOnSelect
					>
						<StateDot color={state.color} className="size-2.5" />
						<span className="min-w-0 flex-1 truncate">{state.name}</span>
						{block && <MoveBlockedHint hint={block.hint} />}
					</DropdownMenuRadioItem>
				);
			})}
		</DropdownMenuRadioGroup>
	);
}

export function AssigneeItems({
	value,
	members,
	currentUserId,
	onChange,
}: {
	value: string | null;
	members: ProjectMember[];
	currentUserId?: string;
	onChange: (assignee: string | null) => void;
}) {
	return (
		<DropdownMenuRadioGroup
			value={value ?? UNASSIGNED}
			onValueChange={(next) => {
				const assignee = next === UNASSIGNED ? null : String(next);
				if (assignee !== value) onChange(assignee);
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
			{sortMembers(members, currentUserId).map((member) => (
				<DropdownMenuRadioItem
					key={member.userId}
					value={member.userId}
					label={member.displayName}
					closeOnSelect
				>
					<MemberAvatar member={member} className="size-5 text-[0.625rem]" />
					<span className="min-w-0 flex-1 truncate">
						{member.displayName}
						{member.userId === currentUserId && (
							<span className="text-muted-foreground"> (you)</span>
						)}
					</span>
				</DropdownMenuRadioItem>
			))}
		</DropdownMenuRadioGroup>
	);
}

export function PriorityItems({
	value,
	onChange,
}: {
	value: IssuePriority;
	onChange: (priority: IssuePriority) => void;
}) {
	return (
		<DropdownMenuRadioGroup
			value={value}
			onValueChange={(next) => {
				if (next !== value && isIssuePriority(next)) onChange(next);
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
	);
}

// Labels stay open as they toggle, so several can change in one go.
export function LabelItems({
	card,
	labels,
}: {
	card: FieldCard;
	labels: Label[];
}) {
	const { mutate: setLabels } = useSetIssueLabels({
		issueId: card.id,
		projectId: card.projectId,
	});
	const value = card.labelIds ?? [];
	return (
		<>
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
		</>
	);
}
