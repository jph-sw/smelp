import * as v from "valibot";
import { countIssues } from "../issue-aggregate";
import { gadgetQuery, hasSource, sourceEntries } from "./source";
import { defineGadget } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One number: how many work items a search finds. With `compare`, also how
 * many of them were created in the last 7 days (today and the 6 before). What
 * matched a week ago isn't kept, since states, assignees and labels change
 * without a snapshot, so new matches are the honest comparison.
 */
export const countGadget = defineGadget({
	config: v.pipe(
		v.object({ ...sourceEntries, compare: v.boolean() }),
		hasSource("Count"),
	),
	defaultSize: { width: 1, height: 1 },
	async run(context, config) {
		const { query, savedSearchName } = await gadgetQuery(context, config);
		const search = { query, today: context.today };
		const { total } = await countIssues(
			context.userId,
			context.workspace,
			search,
		);
		const weekStart = new Date(
			Date.parse(`${context.today}T00:00:00Z`) - 6 * DAY_MS,
		)
			.toISOString()
			.slice(0, 10);
		const createdThisWeek = config.compare
			? (
					await countIssues(context.userId, context.workspace, {
						...search,
						createdSince: weekStart,
					})
				).total
			: null;
		return { query, savedSearchName, total, createdThisWeek, weekStart };
	},
});
