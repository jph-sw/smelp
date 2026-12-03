import { ORPCError } from "@orpc/server";
import * as v from "valibot";
import { requireWorkspacePermission } from "../lib/access";
import {
	applyPlan,
	IMPORT_PERMISSION,
	MappingEntries,
	previewPlan,
} from "../lib/import-apply";
import { JiraCsvError, LIMITS, parseJiraCsv } from "../lib/jira-csv";
import {
	buildJiraPlan,
	JIRA_PROFILE,
	type JiraMapping,
} from "../lib/jira-plan";
import { base } from "../orpc";

const MappingInput = v.object({
	...MappingEntries,
	jiraBaseUrl: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
});

const Csv = v.pipe(v.string(), v.maxLength(LIMITS.fileChars));

function parse(csv: string) {
	try {
		return parseJiraCsv(csv);
	} catch (error) {
		if (error instanceof JiraCsvError) {
			throw new ORPCError("BAD_REQUEST", { message: error.message });
		}
		throw error;
	}
}

const PreviewInput = v.object({
	workspaceId: v.string(),
	csv: Csv,
	mapping: v.optional(MappingInput),
});

// The dry run: parses the file and says exactly what an import with this mapping
// would create. Nothing is saved. Send the mapping again after changing it to see
// the result of the change.
export const previewJiraImport = base
	.input(PreviewInput)
	.handler(async ({ input, context }) => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			IMPORT_PERMISSION,
		);

		const parsed = parse(input.csv);
		return previewPlan(workspace, caller.userId, JIRA_PROFILE.source, (ctx) =>
			buildJiraPlan(parsed, (input.mapping ?? {}) as JiraMapping, ctx),
		);
	});

// Creates everything, or nothing (see applyPlan).
export const applyJiraImport = base
	.input(v.object({ ...PreviewInput.entries, mapping: MappingInput }))
	.handler(async ({ input, context }) => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			IMPORT_PERMISSION,
		);

		const parsed = parse(input.csv);
		return applyPlan(workspace, caller.userId, JIRA_PROFILE, (ctx) =>
			buildJiraPlan(parsed, input.mapping as JiraMapping, ctx),
		);
	});
