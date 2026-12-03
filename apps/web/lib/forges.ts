import type { ForgeProvider } from "@smelp/db";

type Forge = {
	name: string;
	/** What the forge calls a pull request, mid-sentence and to start one. */
	pullRequest: string;
	PullRequest: string;
	/** What goes before a pull request's number, like #12 or GitLab's !12. */
	prefix: string;
};

const FORGES: Record<ForgeProvider, Forge> = {
	github: {
		name: "GitHub",
		pullRequest: "pull request",
		PullRequest: "Pull request",
		prefix: "#",
	},
	gitea: {
		name: "Gitea or Forgejo",
		pullRequest: "pull request",
		PullRequest: "Pull request",
		prefix: "#",
	},
	gitlab: {
		name: "GitLab",
		pullRequest: "merge request",
		PullRequest: "Merge request",
		prefix: "!",
	},
};

/** A forge by its provider. Events and refs from before forges were named are GitHub's. */
export const forgeOf = (provider: string | null | undefined): Forge =>
	FORGES[provider as ForgeProvider] ?? FORGES.github;

/** Names a forge other than GitHub after its pull request, as GitHub's always read without. */
export const onForge = (provider: string | null | undefined) => {
	const forge = forgeOf(provider);
	return forge === FORGES.github ? "" : ` on ${forge.name}`;
};

/** "pull request #12" on GitHub, and "merge request !12 on GitLab". */
export function pullRequestPhrase(
	provider: string | null | undefined,
	number: string | null,
) {
	const forge = forgeOf(provider);
	return `${forge.pullRequest} ${forge.prefix}${number ?? ""}${onForge(provider)}`;
}
