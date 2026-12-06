import * as v from "valibot";
import { runIssueSearch } from "../../routes/issues";
import { gadgetQuery, hasSource, sourceEntries } from "./source";
import { defineGadget } from "./types";

export const WORK_ITEM_COLUMNS = [
	"project",
	"state",
	"assignee",
	"updated",
] as const;

/** A list of the work items a search finds, like the search results page. */
export const workItemsGadget = defineGadget({
	config: v.pipe(
		v.object({
			...sourceEntries,
			limit: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50)),
			columns: v.pipe(
				v.array(v.picklist(WORK_ITEM_COLUMNS)),
				v.maxLength(WORK_ITEM_COLUMNS.length),
			),
		}),
		hasSource("Work items"),
	),
	defaultSize: { width: 2, height: 2 },
	async run(context, config) {
		const { query, savedSearchName } = await gadgetQuery(context, config);
		const results = await runIssueSearch(context.userId, context.workspace, {
			query,
			today: context.today,
		});
		return {
			query,
			savedSearchName,
			items: results.slice(0, config.limit),
			total: results.length,
		};
	},
});
