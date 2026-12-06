import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

export type AutomationRule = Awaited<
	ReturnType<typeof orpc.automationRules.find>
>[number];

export type AutomationRun = Awaited<
	ReturnType<typeof orpc.automationRules.runs>
>["items"][number];

export const automationRulesQueryOptions = ({
	projectId,
}: {
	projectId: string;
}) =>
	queryOptions({
		queryKey: ["automation-rules", projectId],
		queryFn: () => orpc.automationRules.find({ projectId }),
	});

export const automationRunsQueryOptions = ({
	projectId,
	ruleId,
}: {
	projectId: string;
	ruleId: string;
}) =>
	infiniteQueryOptions({
		queryKey: ["automation-runs", projectId, ruleId],
		queryFn: ({ pageParam }) =>
			orpc.automationRules.runs({ projectId, ruleId, offset: pageParam }),
		initialPageParam: 0,
		getNextPageParam: (page) => page.nextOffset ?? undefined,
	});

export const createAutomationRule = (
	input: Parameters<typeof orpc.automationRules.create>[0],
) => orpc.automationRules.create(input);

export const updateAutomationRule = (
	input: Parameters<typeof orpc.automationRules.update>[0],
) => orpc.automationRules.update(input);

export const setAutomationRuleEnabled = (input: {
	id: string;
	enabled: boolean;
}) => orpc.automationRules.setEnabled(input);

export const deleteAutomationRule = (input: { id: string }) =>
	orpc.automationRules.delete(input);
