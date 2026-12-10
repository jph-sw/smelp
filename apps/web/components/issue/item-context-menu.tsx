import type { ProjectMember, tables } from "@smelp/db";
import { useQuery } from "@tanstack/react-query";
import type { MenuController } from "@ui-sdk/react/menu";
import { useRef } from "react";
import { currentUserQueryOptions } from "#/lib/auth";
import type { Label } from "#/lib/data/label";
import type { IssuePriority } from "#/lib/issue-priorities";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
} from "../ui/dropdown-menu";
import { CopyItemOptions } from "./copy-item-menu";
import {
	AssigneeItems,
	type FieldCard,
	LabelItems,
	PriorityItems,
	StateItems,
} from "./item-field-items";

// One menu per board or list, opened by right-click, long press or Shift+F10 on
// a card or row, with that item's key as payload. Without the edit callbacks it
// only copies.
export function ItemContextMenu({
	controller,
	issue,
	workspaceId,
	states,
	members,
	labels,
	onMove,
	onFieldChange,
}: {
	controller: MenuController<string>;
	issue: (id: string) => FieldCard | undefined;
	workspaceId: string;
	states: tables["state"][];
	members: ProjectMember[];
	labels: Label[];
	onMove?: (id: string, stateId: string) => void;
	onFieldChange?: (
		id: string,
		changes: { assignee?: string | null; priority?: IssuePriority },
	) => void;
}) {
	// The card or row the menu opened from. Focus goes back to its link, which
	// Enter and the J and K shortcuts work from, rather than to the card or row.
	const opener = useRef<Element | null>(null);
	const remember = (details: { event?: Event }) => {
		const target = details.event?.target;
		opener.current =
			target instanceof Element
				? target.closest('[data-slot="menu-context-trigger"]')
				: null;
	};
	return (
		<DropdownMenu
			controller={controller}
			onOpenChange={(open, details) => {
				if (open) remember(details);
			}}
			onPayloadChange={(_, details) => remember(details)}
		>
			<DropdownMenuContent
				align="start"
				className="min-w-48"
				finalFocus={() => opener.current?.querySelector("a")}
			>
				{({ payload }) => {
					const card = typeof payload === "string" ? issue(payload) : undefined;
					if (!card) return null;
					return (
						<>
							{onMove && (
								<DropdownMenuSub>
									<DropdownMenuSubTrigger>State</DropdownMenuSubTrigger>
									<DropdownMenuSubContent className="max-h-(--available-height) min-w-48 overflow-y-auto">
										<StateItems
											value={card.state}
											states={states}
											item={card}
											onChange={(stateId) => onMove(card.id, stateId)}
										/>
									</DropdownMenuSubContent>
								</DropdownMenuSub>
							)}
							{onFieldChange && (
								<>
									<AssigneeSubmenu
										card={card}
										members={members}
										onChange={(assignee) =>
											onFieldChange(card.id, { assignee })
										}
									/>
									<DropdownMenuSub>
										<DropdownMenuSubTrigger>Priority</DropdownMenuSubTrigger>
										<DropdownMenuSubContent className="min-w-48">
											<PriorityItems
												value={card.priority}
												onChange={(priority) =>
													onFieldChange(card.id, { priority })
												}
											/>
										</DropdownMenuSubContent>
									</DropdownMenuSub>
									<DropdownMenuSub>
										<DropdownMenuSubTrigger>Labels</DropdownMenuSubTrigger>
										<DropdownMenuSubContent className="max-h-(--available-height) min-w-56 overflow-y-auto">
											<LabelItems card={card} labels={labels} />
										</DropdownMenuSubContent>
									</DropdownMenuSub>
								</>
							)}
							{(onMove || onFieldChange) && <DropdownMenuSeparator />}
							<CopyItemOptions
								workspaceId={workspaceId}
								issueId={card.id}
								title={card.title}
							/>
						</>
					);
				}}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

// Mounted only while the menu shows an editable item, so a read-only list needs
// no query client.
function AssigneeSubmenu({
	card,
	members,
	onChange,
}: {
	card: FieldCard;
	members: ProjectMember[];
	onChange: (assignee: string | null) => void;
}) {
	const { data: user } = useQuery(currentUserQueryOptions);
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>Assignee</DropdownMenuSubTrigger>
			<DropdownMenuSubContent className="max-h-(--available-height) min-w-56 overflow-y-auto">
				<AssigneeItems
					value={card.assignee}
					members={members}
					currentUserId={user?.id}
					onChange={onChange}
				/>
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}
