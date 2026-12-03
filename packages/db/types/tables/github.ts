/** The forge a connected repository lives on. Gitea covers Forgejo too. */
export type ForgeProvider = "github" | "gitea" | "gitlab";

export type project_github_repo = {
	id: string;
	projectId: string;
	provider: ForgeProvider;
	/** A self-hosted forge's address without a trailing slash, null for GitHub. */
	baseUrl: string | null;
	/** owner/name, unique per project in any case, whatever the forge. */
	repo: string;
	secret: string;
	createdBy: string | null;
	createdAt: number;
	/** Where a pull request that mentions an item moves it when it opens. */
	openedStateId: string | null;
	/** Where a merged pull request moves the items it closes. */
	mergedStateId: string | null;
};

export type PullRequestState = "open" | "merged" | "closed";

export type issue_github_ref = {
	id: string;
	issueId: string;
	/** The forge the ref came from, so it's named right after a disconnect. */
	provider: ForgeProvider;
	repo: string;
	/** The branch name, the commit sha or the pull request number. */
	ref: string;
	title: string | null;
	url: string;
	author: string | null;
	createdAt: number;
	updatedAt: number;
} & (
	| { kind: "branch" | "commit"; state: null }
	| { kind: "pull_request"; state: PullRequestState }
);
