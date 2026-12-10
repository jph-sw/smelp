import type { tables } from "@smelp/db";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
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
import {
	answerResolution,
	askForResolution,
	type ResolutionRequest,
	useResolutionRequest,
} from "./resolution-dialog-store";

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
 * Call `changeState` where the state is picked.
 */
export function useResolutionPrompt({
	issue,
	states,
	onChange,
}: {
	issue: Pick<tables["issue"], "id" | "projectId">;
	states: tables["state"][];
	onChange: (change: StateChange) => void;
}): { changeState: (stateId: string) => void } {
	const changeState = (stateId: string) => {
		const state = states.find((candidate) => candidate.id === stateId);
		if (state?.group !== "cancelled") return onChange({ state: stateId });
		void askForResolution({
			projectId: issue.projectId,
			stateName: state.name,
			issueIds: [issue.id],
		}).then((resolutionId) => {
			if (resolutionId) onChange({ state: stateId, resolutionId });
		});
	};
	return { changeState };
}

// Asks why items are cancelled, wherever the move starts. Mounted once.
export function ResolutionDialog() {
	const { open, request } = useResolutionRequest();
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) answerResolution(null);
			}}
		>
			<DialogContent>
				{request && <CancelForm key={request.key} request={request} />}
			</DialogContent>
		</Dialog>
	);
}

function CancelForm({ request }: { request: ResolutionRequest }) {
	const { projectId, stateName, issueIds } = request;
	const single = issueIds.length === 1 ? issueIds[0] : undefined;
	const { data: resolutions = [] } = useQuery(
		resolutionsQueryOptions({ projectId }),
	);
	const { data: relations = [] } = useQuery({
		...issueRelationsQueryOptions({ issueId: single ?? "" }),
		enabled: single !== undefined,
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
		<>
			<DialogHeader>
				<DialogTitle>
					Move {single ?? `${issueIds.length} work items`} to {stateName}
				</DialogTitle>
				<DialogDescription>
					Say why {single ? "it" : "they"} won't be done. Moving{" "}
					{single ? "it" : "one"} back to an open state clears this.
				</DialogDescription>
			</DialogHeader>
			<form
				className="flex flex-col gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					if (value) answerResolution(value);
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
		</>
	);
}
