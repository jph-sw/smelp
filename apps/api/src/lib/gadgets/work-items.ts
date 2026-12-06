import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { runIssueSearch } from "../../routes/issues";
import { defineGadget } from "./types";

const sql = new DB().sqlite;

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
			// The same bound as issues.search, which runs it.
			query: v.pipe(v.string(), v.trim(), v.maxLength(200)),
			// When set, the gadget runs that saved search's current query instead.
			savedSearchId: v.nullable(v.pipe(v.string(), v.maxLength(100))),
			limit: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50)),
			columns: v.pipe(
				v.array(v.picklist(WORK_ITEM_COLUMNS)),
				v.maxLength(WORK_ITEM_COLUMNS.length),
			),
		}),
		v.check(
			(config) => config.query !== "" || config.savedSearchId !== null,
			"A Work items gadget needs a search query or a saved search.",
		),
	),
	defaultSize: { width: 2, height: 2 },
	async run({ userId, workspace, today }, config) {
		let query = config.query;
		let savedSearchName: string | null = null;
		if (config.savedSearchId !== null) {
			// The viewer's own saved search, or a shared one, like the sidebar.
			const search = (
				await sql`
					SELECT * FROM saved_search
					WHERE id = ${config.savedSearchId}
						AND workspaceId = ${workspace.id}
						AND (shared = 1 OR userId = ${userId})
				`
			)[0] as tables["saved_search"] | undefined;
			if (!search) {
				throw new ORPCError("BAD_REQUEST", {
					message: "The saved search this gadget shows is gone or not shared.",
				});
			}
			query = search.query;
			savedSearchName = search.name;
		}
		const results = await runIssueSearch(userId, workspace, { query, today });
		return {
			query,
			savedSearchName,
			items: results.slice(0, config.limit),
			total: results.length,
		};
	},
});
