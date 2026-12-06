import * as v from "valibot";
import { requireWorkspacePermission } from "../lib/access";
import { Day } from "../lib/day";
import { countIssues, GROUP_FIELDS } from "../lib/issue-aggregate";
import { base } from "../orpc";

// How many work items a search finds, grouped by up to two fields, counting
// every match the caller can read instead of the search's first 50.
export const countIssuesProcedure = base
	.input(
		v.object({
			workspaceId: v.string(),
			query: v.pipe(v.string(), v.maxLength(200)),
			groupBy: v.optional(
				v.pipe(
					v.array(v.picklist(GROUP_FIELDS)),
					v.maxLength(2),
					v.check(
						(fields) => new Set(fields).size === fields.length,
						"Group by two different fields.",
					),
				),
			),
			today: v.optional(Day),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
		);
		return countIssues(caller.userId, workspace, input);
	});
