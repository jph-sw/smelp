export type project_github_repo = {
	id: string;
	projectId: string;
	/** owner/name, unique per project in any case. */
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
