import { ORPCError } from "@orpc/server";
import * as v from "valibot";
import { requireWorkspacePermission } from "../lib/access";
import {
	applyPlan,
	IMPORT_PERMISSION,
	MappingEntries,
	previewPlan,
} from "../lib/import-apply";
import type { Mapping } from "../lib/import-plan";
import { LIMITS, LinearCsvError, parseLinearCsv } from "../lib/linear-csv";
import { buildLinearPlan, LINEAR_PROFILE } from "../lib/linear-plan";
import { base } from "../orpc";

const MappingInput = v.object(MappingEntries);

const Csv = v.pipe(v.string(), v.maxLength(LIMITS.fileChars));

function parse(csv: string) {
	try {
		return parseLinearCsv(csv);
	} catch (error) {
		if (error instanceof LinearCsvError) {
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
// would create. Nothing is saved. Leave out the mapping's sprints to take the cycle
// dates from the export.
export const previewLinearImport = base
	.input(PreviewInput)
	.handler(async ({ input, context }) => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			IMPORT_PERMISSION,
		);

		const parsed = parse(input.csv);
		return previewPlan(workspace, caller.userId, LINEAR_PROFILE.source, (ctx) =>
			buildLinearPlan(parsed, (input.mapping ?? {}) as Mapping, ctx),
		);
	});

// Creates everything, or nothing (see applyPlan).
export const applyLinearImport = base
	.input(v.object({ ...PreviewInput.entries, mapping: MappingInput }))
	.handler(async ({ input, context }) => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			IMPORT_PERMISSION,
		);

		const parsed = parse(input.csv);
		return applyPlan(workspace, caller.userId, LINEAR_PROFILE, (ctx) =>
			buildLinearPlan(parsed, input.mapping as Mapping, ctx),
		);
	});
