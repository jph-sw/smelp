import type { ProjectMember } from "@smelp/db";
import type { MenuController } from "@ui-sdk/react/menu";
import type { Label } from "#/lib/data/label";
import type { IssuePriority } from "#/lib/issue-priorities";
import {
	AssigneeItems,
	type FieldCard,
	LabelItems,
	PriorityItems,
} from "../issue/item-field-items";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
} from "../ui/dropdown-menu";

export type CardField = "assignee" | "priority" | "labels";
export type CardFieldMenus = Record<CardField, MenuController<string>>;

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
	issue: (id: string) => FieldCard | undefined;
	members: ProjectMember[];
	labels: Label[];
	currentUserId?: string;
	onChange: (
		id: string,
		changes: { assignee?: string | null; priority?: IssuePriority },
	) => void;
}) {
	const cardOf = (payload: unknown) =>
		typeof payload === "string" ? issue(payload) : undefined;
	return (
		<>
			<DropdownMenu controller={menus.assignee}>
				<DropdownMenuContent
					align="start"
					className="max-h-(--available-height) min-w-56 overflow-y-auto"
				>
					{({ payload }) => {
						const card = cardOf(payload);
						if (!card) return null;
						return (
							<DropdownMenuGroup>
								<DropdownMenuLabel>Assign {card.id} to</DropdownMenuLabel>
								<AssigneeItems
									value={card.assignee}
									members={members}
									currentUserId={currentUserId}
									onChange={(assignee) => onChange(card.id, { assignee })}
								/>
							</DropdownMenuGroup>
						);
					}}
				</DropdownMenuContent>
			</DropdownMenu>
			<DropdownMenu controller={menus.priority}>
				<DropdownMenuContent align="start" className="min-w-48">
					{({ payload }) => {
						const card = cardOf(payload);
						if (!card) return null;
						return (
							<DropdownMenuGroup>
								<DropdownMenuLabel>Priority of {card.id}</DropdownMenuLabel>
								<PriorityItems
									value={card.priority}
									onChange={(priority) => onChange(card.id, { priority })}
								/>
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
						const card = cardOf(payload);
						if (!card) return null;
						return (
							<DropdownMenuGroup>
								<DropdownMenuLabel>Labels of {card.id}</DropdownMenuLabel>
								<LabelItems card={card} labels={labels} />
							</DropdownMenuGroup>
						);
					}}
				</DropdownMenuContent>
			</DropdownMenu>
		</>
	);
}
