import type { tables } from "@smelp/db";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StateDot } from "#/components/issue/state-dot";
import { Checkbox } from "#/components/ui/checkbox";
import { Field, FieldLabel } from "#/components/ui/field";
import { Switch } from "#/components/ui/switch";
import {
	setStateTransitions,
	stateTransitionsQueryOptions,
	type Transition,
} from "#/lib/data/state-transitions";
import { toastError } from "#/lib/errors";

const key = (from: string, to: string) => `${from}\u0000${to}`;

// Every move between two different states, which is what turning the
// restriction on starts from, so nothing changes until a box is cleared.
const everyMove = (states: tables["state"][]) =>
	states.flatMap((from) =>
		states
			.filter((to) => to.id !== from.id)
			.map((to) => ({ from: from.id, to: to.id })),
	);

/**
 * Project settings: whether the project limits which states a work item can
 * move to, and a grid of the moves it allows, from each row's state to each
 * column's.
 */
export function StateTransitionsSettings({
	projectId,
	states,
}: {
	projectId: string;
	states: tables["state"][];
}) {
	const queryClient = useQueryClient();
	const options = stateTransitionsQueryOptions({ projectId });
	const { data: transitions = [] } = useQuery(options);
	const { mutate, isPending } = useMutation({
		mutationFn: (next: Transition[]) =>
			setStateTransitions({ projectId, transitions: next }),
		onMutate: (next) => {
			const previous = queryClient.getQueryData(options.queryKey);
			queryClient.setQueryData(options.queryKey, next);
			return { previous };
		},
		onError: (error, _next, context) => {
			queryClient.setQueryData(options.queryKey, context?.previous);
			toastError(error);
		},
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: options.queryKey }),
	});

	const restricted = transitions.length > 0;
	const allowed = new Set(transitions.map((move) => key(move.from, move.to)));
	const toggle = (from: string, to: string, on: boolean) =>
		mutate(
			on
				? [...transitions, { from, to }]
				: transitions.filter((move) => move.from !== from || move.to !== to),
		);

	return (
		<section className="flex flex-col gap-4 border-t pt-4">
			<Field className="flex-row items-center justify-between gap-4">
				<div>
					<h2 className="text-sm font-semibold">
						<FieldLabel>Restrict moves</FieldLabel>
					</h2>
					<p className="text-sm text-muted-foreground">
						Choose which states a work item can move to from each state.
						Everyone follows these rules, project admins too. When this is off,
						any move is allowed.
					</p>
				</div>
				<Switch
					checked={restricted}
					disabled={isPending || states.length < 2}
					onCheckedChange={(on) => mutate(on ? everyMove(states) : [])}
				/>
			</Field>
			{restricted && (
				<div className="overflow-x-auto">
					<table className="text-sm">
						<caption className="pb-2 text-start text-muted-foreground">
							A work item in a row's state can move to each checked column's
							state. A new state can move to and from every other state until
							you clear its boxes.
						</caption>
						<thead>
							<tr>
								<th scope="col" className="pe-4 text-start font-medium">
									From \ To
								</th>
								{states.map((to) => (
									<th
										key={to.id}
										scope="col"
										className="px-2 pb-2 text-center align-bottom font-medium"
									>
										<span className="inline-flex items-center gap-1.5 whitespace-nowrap">
											<StateDot color={to.color} />
											{to.name}
										</span>
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{states.map((from) => (
								<tr key={from.id}>
									<th
										scope="row"
										className="py-1.5 pe-4 text-start font-medium"
									>
										<span className="inline-flex items-center gap-1.5 whitespace-nowrap">
											<StateDot color={from.color} />
											{from.name}
										</span>
									</th>
									{states.map((to) => {
										if (to.id === from.id) {
											return (
												<td
													key={to.id}
													className="px-2 text-center text-muted-foreground"
												>
													<span aria-hidden>–</span>
												</td>
											);
										}
										const checked = allowed.has(key(from.id, to.id));
										return (
											<td key={to.id} className="px-2 text-center">
												<Checkbox
													aria-label={`Allow moving from ${from.name} to ${to.name}`}
													checked={checked}
													// Clearing the last one would turn the restriction off.
													disabled={checked && transitions.length === 1}
													onCheckedChange={(on) =>
														toggle(from.id, to.id, on === true)
													}
												/>
											</td>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}
