import type { StateMovableBy, tables } from "@smelp/db";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useProjectAccess } from "#/lib/data/project-members";
import { statesQueryOptions } from "#/lib/data/state";
import { setStateMovableBy } from "#/lib/data/state-move-permission";
import { toastError } from "#/lib/errors";
import { MOVABLE_BY_ITEMS } from "#/lib/state-move-permission";
import {
	PeopleContent,
	peopleListItems,
	sortMembers,
} from "../people/people-picker";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";

// "Who can move items here", for one state in project settings. Project admins
// always can, so the choices say who else may.
export function StateMovableBySetting({
	state,
}: {
	state: tables["state"] & { moverIds?: string[] };
}) {
	const queryClient = useQueryClient();
	const { members, user } = useProjectAccess(state.projectId);
	const save = useMutation({
		mutationFn: setStateMovableBy,
		onSettled: () =>
			queryClient.invalidateQueries({
				queryKey: statesQueryOptions({ projectId: state.projectId }).queryKey,
			}),
		onError: (error: Error) => toastError(error),
	});
	// Guests can't change items at all, so naming them would mean nothing.
	const people = sortMembers(
		members.filter((member) => member.role !== "guest"),
		user?.id,
	);
	const named = state.moverIds ?? [];
	const nameOf = (id: string) =>
		members.find((member) => member.userId === id)?.displayName ??
		"Former member";

	return (
		<div className="flex flex-wrap items-center gap-2">
			<Select
				items={MOVABLE_BY_ITEMS}
				value={state.movableBy}
				onValueChange={(next) => {
					if (next && next !== state.movableBy) {
						save.mutate({
							id: state.id,
							movableBy: next as StateMovableBy,
							userIds: next === "members" ? named : [],
						});
					}
				}}
			>
				<SelectTrigger
					aria-label={`Who can move items to ${state.name}`}
					title="Who can move work items into this state. Project admins always can."
					className="w-48"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{MOVABLE_BY_ITEMS.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{state.movableBy === "members" && (
				<Select
					multiple
					modal={false}
					presentation="auto"
					items={peopleListItems(people)}
					value={named}
					itemToLabel={nameOf}
					onValueChange={(next) =>
						save.mutate({
							id: state.id,
							movableBy: "members",
							userIds: next,
						})
					}
				>
					<SelectTrigger
						aria-label={`Members who can move items to ${state.name}`}
						className="w-48 font-normal"
					>
						<span className="min-w-0 flex-1 truncate text-start">
							<SelectValue maxLabels={2}>
								{(value) => value.label || "Admins only so far"}
							</SelectValue>
						</span>
					</SelectTrigger>
					<PeopleContent people={people} currentUserId={user?.id} />
				</Select>
			)}
		</div>
	);
}
