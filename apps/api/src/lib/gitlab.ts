import { createHash, timingSafeEqual } from "node:crypto";
import type { PullRequestState } from "@smelp/db";
import * as v from "valibot";
import type { Delivery, GithubRef } from "./github";

// What GitLab sends, read without HTTP or the database, as the same branches,
// commits and pull requests a GitHub delivery becomes. A merge request is
// stored as a pull request.

const TITLE_LENGTH = 300;

const firstLine = (text: string) =>
	(text.split("\n")[0] ?? "").trim().slice(0, TITLE_LENGTH);

// A self-managed GitLab can serve plain http, but nothing else is a link.
const WebUrl = v.pipe(v.string(), v.url(), v.regex(/^https?:\/\//));
const Project = v.object({ path_with_namespace: v.string(), web_url: WebUrl });

// A deleted branch is pushed with an all-zero "after" sha.
const DELETED = /^0+$/;

const Push = v.object({
	object_kind: v.literal("push"),
	ref: v.string(),
	after: v.string(),
	user_username: v.optional(v.nullable(v.string()), null),
	project: Project,
	commits: v.optional(
		v.array(
			v.object({
				id: v.string(),
				message: v.string(),
				url: WebUrl,
				author: v.optional(v.object({ name: v.optional(v.string()) })),
			}),
		),
		[],
	),
});

// Approvals change nothing smelp shows.
const MERGE_REQUEST_ACTIONS = ["open", "reopen", "update", "close", "merge"];

const MergeRequest = v.object({
	object_kind: v.literal("merge_request"),
	user: v.optional(v.nullable(v.object({ username: v.string() })), null),
	project: Project,
	object_attributes: v.object({
		iid: v.pipe(v.number(), v.integer()),
		title: v.string(),
		description: v.optional(v.nullable(v.string()), null),
		url: WebUrl,
		state: v.picklist(["opened", "locked", "merged", "closed"]),
		// Older GitLab leaves the action out.
		action: v.optional(v.string()),
		source_branch: v.string(),
	}),
});

// "locked" is a merge request on its way to merged.
const STATES: Record<string, PullRequestState> = {
	opened: "open",
	locked: "open",
	merged: "merged",
	closed: "closed",
};

const branchUrl = (projectUrl: string, branch: string) =>
	`${projectUrl}/-/tree/${branch.split("/").map(encodeURIComponent).join("/")}`;

function parsePush(payload: unknown): Delivery | null {
	const parsed = v.safeParse(Push, payload);
	if (!parsed.success) return null;
	const { ref, after, user_username, project, commits } = parsed.output;
	const branch = ref.startsWith("refs/heads/")
		? ref.slice("refs/heads/".length)
		: null;

	const refs: GithubRef[] = commits.map((commit) => ({
		kind: "commit",
		ref: commit.id,
		title: firstLine(commit.message),
		url: commit.url,
		state: null,
		author: commit.author?.name ?? null,
		text: commit.message,
	}));
	// GitLab has no separate event for a new branch: its first push names it.
	if (branch && !DELETED.test(after)) {
		refs.push({
			kind: "branch",
			ref: branch,
			title: null,
			url: branchUrl(project.web_url, branch),
			state: null,
			author: user_username,
			text: branch,
		});
	}
	return { repo: project.path_with_namespace, sender: user_username, refs };
}

function parseMergeRequest(payload: unknown): Delivery | null {
	const parsed = v.safeParse(MergeRequest, payload);
	if (!parsed.success) return null;
	const { user, project, object_attributes: mr } = parsed.output;
	if (mr.action !== undefined && !MERGE_REQUEST_ACTIONS.includes(mr.action)) {
		return null;
	}
	const sender = user?.username ?? null;
	return {
		repo: project.path_with_namespace,
		sender,
		refs: [
			{
				kind: "pull_request",
				ref: String(mr.iid),
				title: mr.title.slice(0, TITLE_LENGTH),
				url: mr.url,
				state: STATES[mr.state] ?? "open",
				// The payload names the author only by id, and whoever opens a merge
				// request is its author. A stored author is kept otherwise.
				author: mr.action === "open" ? sender : null,
				text: [mr.title, mr.description ?? "", mr.source_branch].join("\n"),
			},
		],
	};
}

/** Null for an event this doesn't follow, or a payload of the wrong shape. */
export function parseGitlabDelivery(payload: unknown): Delivery | null {
	const kind = (payload as { object_kind?: unknown } | null)?.object_kind;
	if (kind === "push") return parsePush(payload);
	if (kind === "merge_request") return parseMergeRequest(payload);
	return null;
}

/**
 * GitLab sends the webhook's secret token as it is, not a signature. Both sides
 * are hashed first so the comparison takes the same time at any length.
 */
export function tokenMatches(secret: string, header: string | null) {
	if (header === null) return false;
	const digest = (text: string) => createHash("sha256").update(text).digest();
	return timingSafeEqual(digest(secret), digest(header));
}
