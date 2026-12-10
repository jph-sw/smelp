import type { tables } from "@smelp/db";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StateDot } from "#/components/issue/state-dot";
import { Checkbox } from "#/components/ui/checkbox";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import {
	type ApprovalRule,
	approvalRulesQueryOptions,
	setApprovalRule,
} from "#/lib/data/approval";
import { useProjectAccess } from "#/lib/data/project-members";
import { toastError } from "#/lib/errors";

const NONE = "none";
const COUNT_ITEMS = [
	{ label: "No approval", value: NONE },
	...[1, 2, 3, 4, 5].map((n) => ({
		label: `${n} ${n === 1 ? "approval" : "approvals"}`,
		value: String(n),
	})),
];

type RuleInput = Parameters<typeof setApprovalRule>[0];

function StateRule({
	state,
	rule,
	approverOptions,
	isPending,
	onSave,
}: {
	state: tables["state"];
	rule: ApprovalRule | undefined;
	approverOptions: { userId: string; name: string }[];
	isPending: boolean;
	onSave: (input: RuleInput) => void;
}) {
	const save = (changes: Partial<RuleInput>) =>
		onSave({
			stateId: state.id,
			required: rule?.required ?? 1,
			admins: rule?.admins ?? false,
			approverIds: rule?.approverIds ?? [],
			...changes,
		});

	return (
		<li className="flex flex-col gap-2 border-b py-3 last:border-b-0">
			<div className="flex flex-wrap items-center gap-2">
				<StateDot color={state.color} />
				<span className="min-w-24 text-sm font-medium">{state.name}</span>
				<Select
					items={COUNT_ITEMS}
					value={rule ? String(rule.required) : NONE}
					onValueChange={(next) => {
						if (!next) return;
						if (next === NONE) {
							if (rule) onSave({ stateId: state.id, required: null });
							return;
						}
						// A new rule starts with the project's admins as approvers.
						save(
							rule
								? { required: Number(next) }
								: { required: Number(next), admins: true },
						);
					}}
				>
					<SelectTrigger
						aria-label={`${state.name} approvals needed`}
						className="w-40"
						disabled={isPending}
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{COUNT_ITEMS.map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			{rule && (
				<fieldset className="flex flex-wrap gap-x-4 gap-y-1.5 pl-5">
					<legend className="sr-only">{state.name} approvers</legend>
					<label className="flex items-center gap-1.5 text-sm">
						<Checkbox
							aria-label={`Project admins approve ${state.name}`}
							checked={rule.admins}
							disabled={isPending}
							onCheckedChange={(checked) => save({ admins: checked === true })}
						/>
						Project admins
					</label>
					{approverOptions.map((option) => (
						<label
							key={option.userId}
							className="flex items-center gap-1.5 text-sm"
						>
							<Checkbox
								aria-label={`${option.name} approves ${state.name}`}
								checked={rule.approverIds.includes(option.userId)}
								disabled={isPending}
								onCheckedChange={(checked) =>
									save({
										approverIds:
											checked === true
												? [...rule.approverIds, option.userId]
												: rule.approverIds.filter((id) => id !== option.userId),
									})
								}
							/>
							{option.name}
						</label>
					))}
				</fieldset>
			)}
		</li>
	);
}

/**
 * Per state, whether an item needs sign-off before it moves on to a later
 * state, how many approvals, and who gives them.
 */
export function StateApprovalRules({
	projectId,
	states,
}: {
	projectId: string;
	states: tables["state"][];
}) {
	const queryClient = useQueryClient();
	const options = approvalRulesQueryOptions({ projectId });
	const { data: rules } = useQuery(options);
	const { members } = useProjectAccess(projectId);
	const { mutate, isPending } = useMutation({
		mutationFn: setApprovalRule,
		onError: (e) => toastError(e, "Couldn't save the approval rule."),
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: options.queryKey }),
				queryClient.invalidateQueries({ queryKey: ["approvals"] }),
			]),
	});

	if (!rules) return null;
	const approverOptions = members
		.filter((member) => member.role === "member" || member.role === "admin")
		.map((member) => ({
			userId: member.userId,
			name: member.displayName ?? member.fullName ?? "Member",
		}));

	return (
		<section
			aria-labelledby="approvals-heading"
			className="flex flex-col gap-2"
		>
			<h2 id="approvals-heading" className="text-base font-medium">
				Approvals
			</h2>
			<p className="text-sm text-muted-foreground">
				A work item in a state that needs approval can't move to a state further
				right until enough approvers approve it. Moving it back is always
				allowed, and asks for approval again when it returns.
			</p>
			<ul className="flex flex-col">
				{states.map((state) => (
					<StateRule
						key={state.id}
						state={state}
						rule={rules.find((rule) => rule.stateId === state.id)}
						approverOptions={approverOptions}
						isPending={isPending}
						onSave={(input) => mutate(input)}
					/>
				))}
			</ul>
		</section>
	);
}
