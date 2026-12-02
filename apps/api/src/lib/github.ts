import { createHmac, timingSafeEqual } from "node:crypto";
import type { PullRequestState, tables } from "@smelp/db";
import * as v from "valibot";

// What GitHub sends, read without HTTP or the database. A delivery becomes the
// branches, commits and pull requests it describes, each with the text to search
// for work item keys.

export type GithubRef = Pick<
	tables["issue_github_ref"],
	"ref" | "title" | "url" | "author"
> &
	(
		| { kind: "branch" | "commit"; state: null }
		| { kind: "pull_request"; state: PullRequestState }
	) & { text: string };

export type Delivery = {
	/** owner/name, as GitHub spells it. */
	repo: string;
	/** Who did it on GitHub. */
	sender: string | null;
	refs: GithubRef[];
};

const TITLE_LENGTH = 300;

/**
 * How one forge's payloads differ from GitHub's. Gitea and Forgejo copy
 * GitHub's push, create and pull_request shapes closely enough to share the
 * parsers below.
 */
export type PayloadFormat = {
	/** Which addresses a payload may link to. */
	webUrl: v.GenericSchema<string>;
	/** A branch's page under the repository's address. */
	branchPath: string;
	/** The pull request actions that change what an item shows. */
	pullRequestActions: readonly string[];
};

export const GITHUB_FORMAT: PayloadFormat = {
	webUrl: v.pipe(v.string(), v.url(), v.startsWith("https://")),
	branchPath: "tree",
	pullRequestActions: ["opened", "edited", "reopened", "closed", "synchronize"],
};

const firstLine = (text: string) =>
	(text.split("\n")[0] ?? "").trim().slice(0, TITLE_LENGTH);

type Parser = (payload: unknown) => Delivery | null;

/** The parsers for one forge's events, by event name. */
export function deliveryParsers(format: PayloadFormat): Record<string, Parser> {
	const WebUrl = format.webUrl;
	const Login = v.object({ login: v.string() });
	const Repository = v.object({ full_name: v.string(), html_url: WebUrl });
	const Sender = v.optional(v.nullable(Login), null);

	const Push = v.object({
		ref: v.string(),
		deleted: v.optional(v.boolean(), false),
		repository: Repository,
		sender: Sender,
		commits: v.optional(
			v.nullable(
				v.array(
					v.object({
						id: v.string(),
						message: v.string(),
						url: WebUrl,
						author: v.optional(
							v.nullable(
								v.object({
									name: v.optional(v.string()),
									username: v.optional(v.string()),
								}),
							),
						),
					}),
				),
			),
			[],
		),
	});

	const Create = v.object({
		ref: v.string(),
		ref_type: v.string(),
		repository: Repository,
		sender: Sender,
	});

	const PullRequest = v.object({
		action: v.string(),
		repository: Repository,
		sender: Sender,
		pull_request: v.object({
			number: v.pipe(v.number(), v.integer()),
			title: v.string(),
			body: v.optional(v.nullable(v.string()), null),
			html_url: WebUrl,
			state: v.picklist(["open", "closed"]),
			merged_at: v.optional(v.nullable(v.string()), null),
			user: v.optional(v.nullable(Login), null),
			head: v.object({ ref: v.string() }),
		}),
	});

	const branchRef = (
		repositoryUrl: string,
		branch: string,
		author: string | null,
	): GithubRef => ({
		kind: "branch",
		ref: branch,
		title: null,
		url: `${repositoryUrl}/${format.branchPath}/${branch.split("/").map(encodeURIComponent).join("/")}`,
		state: null,
		author,
		text: branch,
	});

	return {
		push(payload) {
			const parsed = v.safeParse(Push, payload);
			if (!parsed.success) return null;
			const { ref, deleted, repository, sender, commits } = parsed.output;
			const login = sender?.login ?? null;
			const branch = ref.startsWith("refs/heads/")
				? ref.slice("refs/heads/".length)
				: null;

			const refs: GithubRef[] = (commits ?? []).map((commit) => ({
				kind: "commit",
				ref: commit.id,
				title: firstLine(commit.message),
				url: commit.url,
				state: null,
				author: commit.author?.username || commit.author?.name || null,
				text: commit.message,
			}));
			if (branch && !deleted) {
				refs.push(branchRef(repository.html_url, branch, login));
			}
			return { repo: repository.full_name, sender: login, refs };
		},

		create(payload) {
			const parsed = v.safeParse(Create, payload);
			if (!parsed.success || parsed.output.ref_type !== "branch") return null;
			const { ref, repository, sender } = parsed.output;
			const login = sender?.login ?? null;
			const branch = ref.startsWith("refs/heads/")
				? ref.slice("refs/heads/".length)
				: ref;
			return {
				repo: repository.full_name,
				sender: login,
				refs: [branchRef(repository.html_url, branch, login)],
			};
		},

		pull_request(payload) {
			const parsed = v.safeParse(PullRequest, payload);
			if (!parsed.success) return null;
			const { action, repository, sender, pull_request: pr } = parsed.output;
			if (!format.pullRequestActions.includes(action)) return null;
			const state: PullRequestState =
				pr.merged_at !== null ? "merged" : pr.state;
			return {
				repo: repository.full_name,
				sender: sender?.login ?? null,
				refs: [
					{
						kind: "pull_request",
						ref: String(pr.number),
						title: pr.title.slice(0, TITLE_LENGTH),
						url: pr.html_url,
						state,
						author: pr.user?.login ?? null,
						text: [pr.title, pr.body ?? "", pr.head.ref].join("\n"),
					},
				],
			};
		},
	};
}

const GITHUB_PARSERS = deliveryParsers(GITHUB_FORMAT);

/** Null for an event this doesn't follow, or a payload of the wrong shape. */
export function parseDelivery(event: string, payload: unknown) {
	return GITHUB_PARSERS[event]?.(payload) ?? null;
}

/** Whether a hex HMAC-SHA256 of the body under the secret matches. */
export function hexSignatureMatches(
	secret: string,
	body: Uint8Array,
	hex: string | null,
) {
	if (!hex) return false;
	const expected = createHmac("sha256", secret).update(body).digest();
	const given = Buffer.from(hex, "hex");
	return given.length === expected.length && timingSafeEqual(given, expected);
}

export function signatureMatches(
	secret: string,
	body: Uint8Array,
	header: string | null,
) {
	const prefix = "sha256=";
	if (!header?.startsWith(prefix)) return false;
	return hexSignatureMatches(secret, body, header.slice(prefix.length));
}

const escapeRegExp = (text: string) =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The project's work item ids that the text mentions, in any case. A key inside
 * a longer word or number ("XSMELP-1", "SMELP-10") doesn't count as SMELP-1.
 */
export function issueKeys(text: string, projectId: string) {
	const pattern = new RegExp(
		`(?<![A-Za-z0-9])${escapeRegExp(projectId)}-(\\d+)(?![A-Za-z0-9])`,
		"gi",
	);
	const keys = Array.from(
		text.matchAll(pattern),
		(match) => `${projectId}-${match[1]}`,
	);
	return [...new Set(keys)];
}

export type PullRequestMilestone = "linked" | "merged";

/**
 * Whether a ref reaching an item belongs in the item's history: only a pull
 * request's first link and its merge do. `previous` is the state stored before,
 * undefined when the item had no such ref yet.
 */
export function pullRequestMilestones(
	ref: GithubRef,
	previous: PullRequestState | null | undefined,
): PullRequestMilestone[] {
	if (ref.kind !== "pull_request") return [];
	const milestones: PullRequestMilestone[] = [];
	if (previous === undefined) milestones.push("linked");
	if (ref.state === "merged" && previous !== "merged") {
		milestones.push("merged");
	}
	return milestones;
}

/**
 * The keys of issueKeys that a closing keyword names, the way GitHub closes
 * issues: "Fixes GHB-12", "closes: GHB-3", or a Markdown link like
 * "Resolves [GHB-7](…)". A bare mention, or "Part of GHB-7", doesn't close.
 */
export function closingKeys(text: string, projectId: string) {
	const pattern = new RegExp(
		`(?<![A-Za-z0-9])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\\s+\\[?${escapeRegExp(projectId)}-(\\d+)(?![A-Za-z0-9])`,
		"gi",
	);
	const keys = Array.from(
		text.matchAll(pattern),
		(match) => `${projectId}-${match[1]}`,
	);
	return [...new Set(keys)];
}
