import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

// Keep in sync with apps/api/src/routes/insights.ts.
export const INSIGHT_PERIODS = [30, 90, 180, 365] as const;
export type InsightPeriod = (typeof INSIGHT_PERIODS)[number];

export const isInsightPeriod = (value: unknown): value is InsightPeriod =>
	INSIGHT_PERIODS.includes(value as InsightPeriod);

export type ProjectInsights = Awaited<ReturnType<typeof orpc.insights.find>>;

export const projectInsightsQueryOptions = ({
	projectId,
	days,
}: {
	projectId: string;
	days: InsightPeriod;
}) =>
	queryOptions({
		queryKey: ["insights", projectId, days],
		queryFn: () => orpc.insights.find({ projectId, days }),
	});
