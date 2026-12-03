import { ORPCError } from "@orpc/server";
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
import { buildPlan, type ImportData, type Mapping } from "../lib/import-plan";
import { base } from "../orpc";

// Importing a GitHub repository takes three calls. `fetch` reads the repository with
// the token and streams its progress; the token is dropped once it's done, and what
// was read is kept here for an hour. `preview` and `apply` then work on that copy,
// like the Jira import works on its file.

const SNAPSHOT_TTL = 60 * 60 * 1000;

type Snapshot = {
	workspaceId: string;
	userId: string;
	data: ImportData<GithubIssue>;
	expiresAt: number;
};

const snapshots = new Map<string, Snapshot>();

function sweep() {
	const now = Date.now();
	for (const [id, snapshot] of snapshots) {
		if (snapshot.expiresAt <= now) snapshots.delete(id);
	}
}

function snapshotFor(id: string, workspaceId: string, userId: string) {
	sweep();
	const snapshot = snapshots.get(id);
	if (
		!snapshot ||
		snapshot.workspaceId !== workspaceId ||
		snapshot.userId !== userId
	) {
		throw new ORPCError("NOT_FOUND", {
			message:
				"What was read from GitHub has expired. Fetch the repository again.",
		});
	}
	return snapshot;
}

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

		const abort = new AbortController();
		// Set from the progress callback, which TypeScript can't follow.
		let latest = null as GithubProgress | null;
		let wake: (() => void) | null = null;
		let finished = false;
		const job = fetchGithubRepo({
			repo: input.repo,
			token: input.token,
			signal: abort.signal,
			onProgress: (progress) => {
				latest = progress;
				wake?.();
			},
		});
		// Its failure is read below, after the last progress went out.
		job
			.catch(() => undefined)
			.finally(() => {
				finished = true;
				wake?.();
			});

		try {
			while (!finished) {
				if (!latest) {
					await new Promise<void>((resolve) => {
						wake = resolve;
					});
					wake = null;
				}
				const progress = latest;
				latest = null;
				if (progress) yield { type: "progress" as const, progress };
			}

			let data: ImportData<GithubIssue>;
			try {
				data = await job;
			} catch (error) {
				if (error instanceof GithubImportError) {
					throw new ORPCError("BAD_REQUEST", { message: error.message });
				}
				throw error;
			}

			// One copy per person and workspace: a new fetch replaces the last.
			sweep();
			for (const [id, snapshot] of snapshots) {
				if (
					snapshot.workspaceId === workspace.id &&
					snapshot.userId === caller.userId
				) {
					snapshots.delete(id);
				}
			}
			const snapshotId = crypto.randomUUID();
			snapshots.set(snapshotId, {
				workspaceId: workspace.id,
				userId: caller.userId,
				data,
				expiresAt: Date.now() + SNAPSHOT_TTL,
			});

			const dryRun = await previewPlan(
				workspace,
				caller.userId,
				GITHUB_PROFILE.source,
				plan(data, {}),
			);
			yield { type: "done" as const, snapshotId, dryRun };
		} finally {
			// The browser went away: stop asking GitHub.
			abort.abort();
		}
	});

export const previewGithubImport = base
	.input(PreviewInput)
	.handler(async ({ input, context }) => {
		const { caller, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			IMPORT_PERMISSION,
		);
		const { data } = snapshotFor(input.snapshotId, workspace.id, caller.userId);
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
		const { data } = snapshotFor(input.snapshotId, workspace.id, caller.userId);
		const result = await applyPlan(
			workspace,
			caller.userId,
			GITHUB_PROFILE,
			plan(data, input.mapping),
		);
		snapshots.delete(input.snapshotId);
		return result;
	});
