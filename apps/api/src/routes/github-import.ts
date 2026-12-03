import * as v from "valibot";
import { requireWorkspacePermission } from "../lib/access";
import {
	fetchGithubRepo,
	GITHUB_PROFILE,
	GithubImportError,
	type GithubIssue,
	type GithubProgress,
} from "../lib/github-import";
import {
	applyPlan,
	IMPORT_PERMISSION,
	MappingEntries,
	previewPlan,
} from "../lib/import-apply";
import { snapshotStore, streamFetch } from "../lib/import-fetch";
import { buildPlan, type ImportData, type Mapping } from "../lib/import-plan";
import { base } from "../orpc";

// Importing a GitHub repository takes three calls. `fetch` reads the repository with
// the token and streams its progress; the token is dropped once it's done, and what
// was read is kept for an hour. `preview` and `apply` then work on that copy, like
// the Jira import works on its file.

const snapshots = snapshotStore<ImportData<GithubIssue>>(
	"What was read from GitHub has expired. Fetch the repository again.",
);

const FetchInput = v.object({
	workspaceId: v.string(),
	repo: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(300)),
	token: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
});

const MappingInput = v.object(MappingEntries);

const PreviewInput = v.object({
	workspaceId: v.string(),
	snapshotId: v.pipe(v.string(), v.maxLength(64)),
	mapping: v.optional(MappingInput),
});

const plan =
	(data: ImportData<GithubIssue>, mapping: Mapping) =>
	(ctx: Parameters<typeof buildPlan>[2]) =>
		buildPlan(data, mapping, ctx, GITHUB_PROFILE);

// Streams progress while it reads the repository, then ends with the dry run for
// the default choices and the id to preview and apply with.
export const fetchGithubImport = base
	.input(FetchInput)
	.handler(async function* ({ input, context }) {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			IMPORT_PERMISSION,
		);

		const data = yield* streamFetch<GithubProgress, ImportData<GithubIssue>>(
			(signal, onProgress) =>
				fetchGithubRepo({
					repo: input.repo,
					token: input.token,
					signal,
					onProgress,
				}),
			GithubImportError,
		);
		const snapshotId = snapshots.put(workspace.id, caller.userId, data);
		const dryRun = await previewPlan(
			workspace,
			caller.userId,
			GITHUB_PROFILE.source,
			plan(data, {}),
		);
		yield { type: "done" as const, snapshotId, dryRun };
	});

export const previewGithubImport = base
	.input(PreviewInput)
	.handler(async ({ input, context }) => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			IMPORT_PERMISSION,
		);
		const data = snapshots.get(input.snapshotId, workspace.id, caller.userId);
		return previewPlan(
			workspace,
			caller.userId,
			GITHUB_PROFILE.source,
			plan(data, input.mapping ?? {}),
		);
	});

export const applyGithubImport = base
	.input(v.object({ ...PreviewInput.entries, mapping: MappingInput }))
	.handler(async ({ input, context }) => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			IMPORT_PERMISSION,
		);
		const data = snapshots.get(input.snapshotId, workspace.id, caller.userId);
		const result = await applyPlan(
			workspace,
			caller.userId,
			GITHUB_PROFILE,
			plan(data, input.mapping),
		);
		snapshots.delete(input.snapshotId);
		return result;
	});
