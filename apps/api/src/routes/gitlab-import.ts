import { ORPCError } from "@orpc/server";
import * as v from "valibot";
import { requireWorkspacePermission } from "../lib/access";
import {
	fetchGitlabProject,
	GITLAB_PROFILE,
	type GitlabData,
	GitlabImportError,
	type GitlabProgress,
	parseBaseUrl,
} from "../lib/gitlab-import";
import {
	applyPlan,
	IMPORT_PERMISSION,
	MappingEntries,
	previewPlan,
} from "../lib/import-apply";
import { snapshotStore, streamFetch } from "../lib/import-fetch";
import { buildPlan, type Mapping, type PlanContext } from "../lib/import-plan";
import { outboundRefusal } from "../lib/outbound-address";
import { base } from "../orpc";

// Importing a GitLab project works like importing a GitHub repository: `fetch`
// reads it with the token and streams its progress, and `preview` and `apply` work
// on what was read, kept for an hour.

const snapshots = snapshotStore<GitlabData>(
	"What was read from GitLab has expired. Fetch the project again.",
);

const FetchInput = v.object({
	workspaceId: v.string(),
	baseUrl: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(300))),
	project: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(600)),
	token: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
});

const MappingInput = v.object(MappingEntries);

const PreviewInput = v.object({
	workspaceId: v.string(),
	snapshotId: v.pipe(v.string(), v.maxLength(64)),
	mapping: v.optional(MappingInput),
});

// Without the importer's own sprint choices, iterations come across on their own
// days. Once they send choices (even none), those count.
const plan = (data: GitlabData, mapping: Mapping) => (ctx: PlanContext) =>
	buildPlan(
		data,
		{
			...mapping,
			sprints: mapping.sprints ?? Object.fromEntries(data.iterationDates),
		},
		ctx,
		GITLAB_PROFILE,
	);

// Streams progress while it reads the project, then ends with the dry run for the
// default choices and the id to preview and apply with.
export const fetchGitlabImport = base
	.input(FetchInput)
	.handler(async function* ({ input, context }) {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			IMPORT_PERMISSION,
		);

		// A self-managed address is the importer's choice, so it gets the same check
		// as a webhook's: no private network unless the instance admin allows it.
		const baseUrl = parseBaseUrl(input.baseUrl);
		const refusal = baseUrl
			? await outboundRefusal(baseUrl)
			: "Give the GitLab address as https://gitlab.example.com";
		if (refusal) throw new ORPCError("BAD_REQUEST", { message: `${refusal}.` });

		const data = yield* streamFetch<GitlabProgress, GitlabData>(
			(signal, onProgress) =>
				fetchGitlabProject({
					baseUrl: baseUrl as string,
					project: input.project,
					token: input.token,
					signal,
					onProgress,
				}),
			GitlabImportError,
		);
		const snapshotId = snapshots.put(workspace.id, caller.userId, data);
		const dryRun = await previewPlan(
			workspace,
			caller.userId,
			GITLAB_PROFILE.source,
			plan(data, {}),
		);
		yield { type: "done" as const, snapshotId, dryRun };
	});

export const previewGitlabImport = base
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
			GITLAB_PROFILE.source,
			plan(data, input.mapping ?? {}),
		);
	});

export const applyGitlabImport = base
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
			GITLAB_PROFILE,
			plan(data, input.mapping),
		);
		snapshots.delete(input.snapshotId);
		return result;
	});
