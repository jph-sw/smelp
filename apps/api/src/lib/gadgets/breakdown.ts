import * as v from "valibot";
import { countIssues, GROUP_FIELDS } from "../issue-aggregate";
import { gadgetQuery, hasSource, sourceEntries } from "./source";
import { defineGadget } from "./types";

export const BREAKDOWN_CHARTS = ["donut", "bar"] as const;

/** A search's work items counted by one field, drawn as a donut or bars. */
export const breakdownGadget = defineGadget({
	config: v.pipe(
		v.object({
			...sourceEntries,
			groupBy: v.picklist(GROUP_FIELDS),
			chart: v.picklist(BREAKDOWN_CHARTS),
		}),
		hasSource("Breakdown"),
	),
	defaultSize: { width: 2, height: 2 },
	async run(context, config) {
		const { query, savedSearchName } = await gadgetQuery(context, config);
		const counts = await countIssues(context.userId, context.workspace, {
			query,
			today: context.today,
			groupBy: [config.groupBy],
		});
		return {
			query,
			savedSearchName,
			total: counts.total,
			segments: counts.rows.flatMap(({ values: [value], count }) =>
				value ? [{ ...value, count }] : [],
			),
		};
	},
});
