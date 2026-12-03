import { orpc } from "../orpc";

type Fetch = Parameters<typeof orpc.githubImport.fetch>[0];
type Preview = Parameters<typeof orpc.githubImport.preview>[0];

export type GithubImportMapping = NonNullable<Preview["mapping"]>;
export type GithubFetchEvent =
	Awaited<ReturnType<typeof orpc.githubImport.fetch>> extends AsyncIterator<
		infer E
	>
		? E
		: never;
export type GithubProgress = Extract<
	GithubFetchEvent,
	{ type: "progress" }
>["progress"];

/** Reads the repository, reporting progress, and resolves with the dry run. */
export async function fetchGithubImport(
	input: Fetch,
	onProgress: (progress: GithubProgress) => void,
) {
	for await (const event of await orpc.githubImport.fetch(input)) {
		if (event.type === "progress") onProgress(event.progress);
		else return { snapshotId: event.snapshotId, dryRun: event.dryRun };
	}
	throw new Error("The import stopped before GitHub was read.");
}

export const previewGithubImport = (input: Preview) =>
	orpc.githubImport.preview(input);

export const applyGithubImport = (
	input: Omit<Preview, "mapping"> & { mapping: GithubImportMapping },
) => orpc.githubImport.apply(input);
