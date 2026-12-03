import { orpc } from "../orpc";

type Fetch = Parameters<typeof orpc.gitlabImport.fetch>[0];
type Preview = Parameters<typeof orpc.gitlabImport.preview>[0];

export type GitlabImportMapping = NonNullable<Preview["mapping"]>;
export type GitlabFetchEvent =
	Awaited<ReturnType<typeof orpc.gitlabImport.fetch>> extends AsyncIterator<
		infer E
	>
		? E
		: never;
export type GitlabProgress = Extract<
	GitlabFetchEvent,
	{ type: "progress" }
>["progress"];

/** Reads the project, reporting progress, and resolves with the dry run. */
export async function fetchGitlabImport(
	input: Fetch,
	onProgress: (progress: GitlabProgress) => void,
) {
	for await (const event of await orpc.gitlabImport.fetch(input)) {
		if (event.type === "progress") onProgress(event.progress);
		else return { snapshotId: event.snapshotId, dryRun: event.dryRun };
	}
	throw new Error("The import stopped before GitLab was read.");
}

export const previewGitlabImport = (input: Preview) =>
	orpc.gitlabImport.preview(input);

export const applyGitlabImport = (
	input: Omit<Preview, "mapping"> & { mapping: GitlabImportMapping },
) => orpc.gitlabImport.apply(input);
