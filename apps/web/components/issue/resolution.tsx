import type { tables } from "@smelp/db";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { issueRelationsQueryOptions } from "#/lib/data/issue";
import { isClosedGroup, resolutionsQueryOptions } from "#/lib/data/resolution";
import { cn } from "#/lib/utils";
import { Button } from "../ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";
import { PropertyRow, QUIET_TRIGGER } from "./property-group";

type StateChange = { state: string; resolutionId?: string };

/** Why a closed item was closed, beside its state. Open items have none. */
export function ResolutionProperty({
	issue,
	states,
	disabled,
	onChange,
}: {
	issue: Pick<tables["issue"], "projectId" | "state" | "resolutionId">;
	states: tables["state"][];
	disabled: boolean;
	onChange: (resolutionId: string) => void;
}) {
	const { data: resolutions } = useQuery(
		resolutionsQueryOptions({ projectId: issue.projectId }),
	);
	const group = states.find((state) => state.id === issue.state)?.group;
	if (!resolutions || (!isClosedGroup(group) && !issue.resolutionId)) {
		return null;
	}
	const items = resolutions.map((resolution) => ({
		label: resolution.name,
		value: resolution.id,
	}));
	return (
		<PropertyRow label="Resolution">
			<Select
				items={items}
				value={issue.resolutionId}
				placeholder="None"
				disabled={disabled}
				onValueChange={(next) => next && onChange(next)}
			>
				<SelectTrigger
					aria-label="Resolution"
					className={cn(
						QUIET_TRIGGER,
						"h-8",
						!issue.resolutionId && "text-muted-foreground",
					)}
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</PropertyRow>
	);
}

/**
 * Changes an item's state, first asking why when the new state cancels it.
 * Render `dialog` once; call `changeState` where the state is picked.
 */
export function useResolutionPrompt({
	issue,
	states,
	onChange,
}: {
	issue: Pick<tables["issue"], "id" | "projectId">;
	states: tables["state"][];
	onChange: (change: StateChange) => void;
}): { changeState: (stateId: string) => void; dialog: ReactNode } {
	// The target stays set while the dialog closes, so its text holds still.
	const [target, setTarget] = useState<string | null>(null);
	const [open, setOpen] = useState(false);
	// Each opening starts a fresh dialog, with nothing chosen yet.
	const [opened, setOpened] = useState(0);
	const changeState = (stateId: string) => {
		const group = states.find((state) => state.id === stateId)?.group;
		if (group === "cancelled") {
			setTarget(stateId);
			setOpened((count) => count + 1);
			setOpen(true);
		} else onChange({ state: stateId });
	};
	const state = states.find((candidate) => candidate.id === target);
	return {
		changeState,
		dialog: (
			<CancelDialog
				key={opened}
				issue={issue}
				open={open}
				stateName={state?.name ?? ""}
				onClose={() => setOpen(false)}
				onConfirm={(resolutionId) => {
					if (target) onChange({ state: target, resolutionId });
					setOpen(false);
				}}
			/>
		),
	};
}

function CancelDialog({
	issue,
	open,
	stateName,
	onClose,
	onConfirm,
}: {
	issue: Pick<tables["issue"], "id" | "projectId">;
	open: boolean;
	/** The cancelled state being moved to. */
	stateName: string;
	onClose: () => void;
	onConfirm: (resolutionId: string) => void;
}) {
	const { data: resolutions = [] } = useQuery({
		...resolutionsQueryOptions({ projectId: issue.projectId }),
		enabled: open,
	});
	const { data: relations = [] } = useQuery({
		...issueRelationsQueryOptions({ issueId: issue.id }),
		enabled: open,
	});
	const [chosen, setChosen] = useState<string | null>(null);
	// An item marked as a duplicate of another is most likely closed as one.
	const isDuplicate = relations.some(
		(relation) => relation.kind === "duplicates",
	);
	const suggested = isDuplicate
		? resolutions.find(
				(resolution) => resolution.name.toLowerCase() === "duplicate",
			)?.id
		: undefined;
	const value = resolutions.some((resolution) => resolution.id === chosen)
		? chosen
		: (suggested ?? null);
	const items = resolutions.map((resolution) => ({
		label: resolution.name,
		value: resolution.id,
	}));

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						Move {issue.id} to {stateName}
					</DialogTitle>
					<DialogDescription>
						Say why it won't be done. Moving it back to an open state clears
						this.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (value) onConfirm(value);
					}}
				>
					<div className="flex flex-col gap-1.5">
						<Label id="cancel-resolution">Resolution</Label>
						<Select
							items={items}
							value={value}
							placeholder="Choose a resolution"
							onValueChange={(next) => setChosen(next)}
						>
							<SelectTrigger
								aria-labelledby="cancel-resolution"
								className="w-full"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{items.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<DialogFooter>
						<Button type="submit" disabled={!value}>
							Move to {stateName}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
