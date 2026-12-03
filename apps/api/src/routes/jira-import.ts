import { ORPCError } from "@orpc/server";
import * as v from "valibot";
import { requireWorkspacePermission } from "../lib/access";
import {
	applyPlan,
	IMPORT_PERMISSION,
	previewPlan,
} from "../lib/import-apply";
import { STATE_TARGETS } from "../lib/import-plan";
import { JiraCsvError, LIMITS, parseJiraCsv } from "../lib/jira-csv";
import { buildJiraPlan, JIRA_PROFILE, type JiraMapping } from "../lib/jira-plan";
import { base } from "../orpc";

const MappingInput = v.object({
	projects: v.optional(
		v.record(
			v.pipe(v.string(), v.maxLength(100)),
			v.object({
				include: v.optional(v.boolean()),
				id: v.optional(v.pipe(v.string(), v.maxLength(20))),
				name: v.optional(v.pipe(v.string(), v.maxLength(200))),
				access: v.optional(v.picklist(["public", "private"])),
			}),
		),
	),
	statuses: v.optional(
		v.record(v.pipe(v.string(), v.maxLength(300)), v.picklist(STATE_TARGETS)),
	),
	users: v.optional(
		v.record(
			v.pipe(v.string(), v.maxLength(300)),
			v.nullable(v.pipe(v.string(), v.maxLength(100))),
		),
	),
	// Dates stay loose here, so a bad one comes back as a dry-run error.
	sprints: v.optional(
		v.record(
			v.pipe(v.string(), v.maxLength(64)),
			v.object({
				startDate: v.pipe(v.string(), v.maxLength(10)),
				endDate: v.pipe(v.string(), v.maxLength(10)),
			}),
		),
	),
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
