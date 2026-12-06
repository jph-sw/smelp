import * as v from "valibot";
import { countIssues, GROUP_FIELDS } from "../issue-aggregate";
import { gadgetQuery, hasSource, sourceEntries } from "./source";
import { defineGadget } from "./types";

/** A search's work items counted by two fields, as rows and columns. */
export const twoWayTableGadget = defineGadget({
	config: v.pipe(
		v.object({
			...sourceEntries,
			rows: v.picklist(GROUP_FIELDS),
			columns: v.picklist(GROUP_FIELDS),
		}),
		hasSource("Two-way table"),
		v.check(
			(config) => config.rows !== config.columns,
			"Pick two different fields for the rows and the columns.",
		),
	),
	defaultSize: { width: 2, height: 2 },
	async run(context, config) {
		const { query, savedSearchName } = await gadgetQuery(context, config);
		const counts = await countIssues(context.userId, context.workspace, {
			query,
			today: context.today,
			groupBy: [config.rows, config.columns],
		});
		return {
			query,
			savedSearchName,
			total: counts.total,
			cells: counts.rows.flatMap(({ values: [row, column], count }) =>
				row && column ? [{ row, column, count }] : [],
			),
		};
	},
});
