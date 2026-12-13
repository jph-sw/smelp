import * as v from "valibot";
import { requireProjectPermission } from "../lib/access";
import { issueTypesOf } from "../lib/issue-type";
import { base } from "../orpc";

/** A project's work item types, in their list order. */
export const findIssueTypes = base
	.input(v.object({ projectId: v.string() }))
	.handler(async ({ input, context }) => {
		const { project } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:read",
			{ public: true },
		);
		return issueTypesOf(project.id);
	});
