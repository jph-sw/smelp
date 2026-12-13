import type { DefaultIssueTypeName } from "@smelp/db";
import * as v from "valibot";
import type { ImportData, ImportIssue, SourceProfile } from "./import-plan";

// Reads a GitHub repository's issues through the REST API into ImportData. Nothing
// here touches the database, and the token only lives for the length of the fetch.
// Everything GitHub returns is untrusted text: it is only ever stored as text.

export const GITHUB_API = "https://api.github.com";

export const GITHUB_LIMITS = {
	/** Issues and pull requests, which GitHub lists together. */
	items: 20_000,
	comments: 100_000,
	/** Profiles looked up for an email and full name to match people by. */
	profiles: 100,
	/** The longest rate-limit wait sat out before giving up, in ms. */
	wait: 60_000,
	retries: 3,
} as const;

export class GithubImportError extends Error {}
class RateLimited extends GithubImportError {}

export type GithubIssue = ImportIssue & {
	/** Assignees after the first, who can't be assigned in smelp. */
	otherAssignees: string[];
};

export type GithubProgress = {
	phase: "repository" | "issues" | "comments" | "people";
	issues: number;
	comments: number;
	requests: number;
	/** When a rate-limit wait ends, in ms since the epoch. */
	waitingUntil: number | null;
};

const REPO_PART = /^[A-Za-z0-9_.-]{1,100}$/;

/** "owner/name", or a github.com address of the repository. */
export function parseRepo(input: string): string | null {
	let text = input.trim();
	const url = text.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/(.+)$/i);
	if (url) text = url[1] as string;
	const [owner, name, ...rest] = text
		.replace(/\.git$/i, "")
		.replace(/\/+$/, "")
		.split("/");
	if (!owner || !name || rest.length > 0) return null;
	if (!REPO_PART.test(owner) || !REPO_PART.test(name)) return null;
	if (name === "." || name === "..") return null;
	return `${owner}/${name}`;
}

const Login = v.object({ login: v.string() });
const Label = v.union([
	v.string(),
	v.object({
		name: v.optional(v.nullable(v.string()), null),
		color: v.optional(v.nullable(v.string()), null),
	}),
]);
const Repository = v.object({
	full_name: v.string(),
	name: v.string(),
	description: v.optional(v.nullable(v.string()), null),
});
const Issue = v.object({
	id: v.number(),
	number: v.number(),
	title: v.string(),
	body: v.optional(v.nullable(v.string()), null),
	html_url: v.string(),
	state: v.string(),
	state_reason: v.optional(v.nullable(v.string()), null),
	user: v.optional(v.nullable(Login), null),
	assignees: v.optional(v.nullable(v.array(Login)), null),
	labels: v.optional(v.array(Label), []),
	milestone: v.optional(
		v.nullable(
			v.object({
				title: v.string(),
				description: v.optional(v.nullable(v.string()), null),
				due_on: v.optional(v.nullable(v.string()), null),
			}),
		),
		null,
	),
	type: v.optional(v.nullable(v.object({ name: v.string() })), null),
	pull_request: v.optional(v.unknown()),
	created_at: v.string(),
	updated_at: v.optional(v.nullable(v.string()), null),
});
const Comment = v.object({
	issue_url: v.string(),
	body: v.optional(v.nullable(v.string()), null),
	user: v.optional(v.nullable(Login), null),
	created_at: v.string(),
});
const Profile = v.object({
	name: v.optional(v.nullable(v.string()), null),
	email: v.optional(v.nullable(v.string()), null),
});

type Options = {
	repo: string;
	token?: string;
	fetch?: (url: string, init: RequestInit) => Promise<Response>;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	signal?: AbortSignal;
	onProgress?: (progress: GithubProgress) => void;
};

const time = (value: string | null | undefined) => {
	if (!value) return null;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? null : ms;
};

function nextPage(link: string | null): string | null {
	if (!link) return null;
	for (const part of link.split(",")) {
		const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
		if (match) return match[1] as string;
	}
	return null;
}

export async function fetchGithubRepo(
	options: Options,
): Promise<ImportData<GithubIssue>> {
	const repo = parseRepo(options.repo);
	if (!repo) {
		throw new GithubImportError(
			'Give the repository as "owner/name", or its github.com address.',
		);
	}
	const fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
	const sleep = options.sleep ?? ((ms) => Bun.sleep(ms));
	const now = options.now ?? Date.now;
	const token = options.token?.trim();
	const headers: Record<string, string> = {
		accept: "application/vnd.github+json",
		"x-github-api-version": "2022-11-28",
		"user-agent": "smelp-import",
	};
	if (token) headers.authorization = `Bearer ${token}`;

	const progress: GithubProgress = {
		phase: "repository",
		issues: 0,
		comments: 0,
		requests: 0,
		waitingUntil: null,
	};
	const report = () => options.onProgress?.({ ...progress });

	async function request(url: string): Promise<Response> {
		// The token goes to GitHub's API and nowhere else, even if a Link header
		// pointed somewhere else.
		if (!url.startsWith(`${GITHUB_API}/`)) {
			throw new GithubImportError("GitHub sent a link outside its API.");
		}
		for (let attempt = 0; ; attempt++) {
			options.signal?.throwIfAborted();
			progress.requests++;
			const response = await fetchFn(url, {
				headers,
				signal: options.signal,
			});
			if (response.ok) return response;

			const retryAfter = Number(response.headers.get("retry-after"));
			const remaining = response.headers.get("x-ratelimit-remaining");
			const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
			const limited =
				(response.status === 403 || response.status === 429) &&
				(retryAfter > 0 || remaining === "0");
			if (limited) {
				const wait =
					retryAfter > 0
						? retryAfter * 1000
						: Math.max(0, reset - now()) + 1000;
				if (wait > GITHUB_LIMITS.wait || attempt >= GITHUB_LIMITS.retries) {
					const until =
						reset > 0
							? ` until ${new Date(reset).toISOString().slice(11, 16)} UTC`
							: "";
					throw new RateLimited(
						`GitHub's rate limit for ${token ? "this token" : "requests without a token"} is used up${until}. Try again then${token ? "" : ", or add a token"}.`,
					);
				}
				progress.waitingUntil = now() + wait;
				report();
				await sleep(wait);
				progress.waitingUntil = null;
				report();
				continue;
			}
			if (response.status >= 500 && attempt < GITHUB_LIMITS.retries) {
				await sleep(1000 * (attempt + 1));
				continue;
			}
			if (response.status === 401) {
				throw new GithubImportError(
					"GitHub didn't accept the token. Check it and try again.",
				);
			}
			if (response.status === 404) {
				throw new GithubImportError(
					`GitHub has no repository ${repo}, or the token can't read it.`,
				);
			}
			if (response.status === 403) {
				throw new GithubImportError(
					"GitHub refused the request. The token needs read access to the repository's issues.",
				);
			}
			if (response.status === 410) {
				throw new GithubImportError(
					"Issues are turned off in this repository.",
				);
			}
			throw new GithubImportError(
				`GitHub answered with status ${response.status}. Try again later.`,
			);
		}
	}

	async function json<T>(
		schema: v.GenericSchema<unknown, T>,
		response: Response,
	): Promise<T> {
		const result = v.safeParse(schema, await response.json());
		if (!result.success) {
			throw new GithubImportError(
				"GitHub sent a reply this importer can't read.",
			);
		}
		return result.output;
	}

	async function* pages<T>(
		schema: v.GenericSchema<unknown, T>,
		first: string,
	): AsyncGenerator<T[]> {
		let url: string | null = first;
		while (url) {
			const response = await request(url);
			yield await json(v.array(schema), response);
			url = nextPage(response.headers.get("link"));
		}
	}

	report();
	const base = `${GITHUB_API}/repos/${repo}`;
	const repository = await json(Repository, await request(base));
	const projectKey = repository.full_name;

	// ---- Issues: the list holds pull requests too, which are left out ------------
	progress.phase = "issues";
	report();
	const raw: v.InferOutput<typeof Issue>[] = [];
	let listed = 0;
	for await (const page of pages(
		Issue,
		`${base}/issues?state=all&sort=created&direction=asc&per_page=100`,
	)) {
		listed += page.length;
		if (listed > GITHUB_LIMITS.items) {
			throw new GithubImportError(
				`This repository has more than ${GITHUB_LIMITS.items.toLocaleString("en")} issues and pull requests, more than one import takes.`,
			);
		}
		for (const issue of page)
			if (issue.pull_request === undefined) raw.push(issue);
		progress.issues = raw.length;
		report();
	}
	const numbers = new Set(raw.map((issue) => issue.number));

	// ---- Comments: one listing for the whole repository --------------------------
	progress.phase = "comments";
	report();
	const comments = new Map<number, v.InferOutput<typeof Comment>[]>();
	let commentsListed = 0;
	for await (const page of pages(
		Comment,
		`${base}/issues/comments?sort=created&direction=asc&per_page=100`,
	)) {
		commentsListed += page.length;
		if (commentsListed > GITHUB_LIMITS.comments) {
			throw new GithubImportError(
				`This repository has more than ${GITHUB_LIMITS.comments.toLocaleString("en")} comments, more than one import takes.`,
			);
		}
		for (const comment of page) {
			const number = Number(comment.issue_url.match(/\/issues\/(\d+)$/)?.[1]);
			if (!numbers.has(number)) continue;
			const list = comments.get(number) ?? [];
			list.push(comment);
			comments.set(number, list);
			progress.comments++;
		}
		report();
	}

	// ---- People: GitHub only names logins, so profiles add a name and email ------
	progress.phase = "people";
	report();
	const seen = new Map<string, number>();
	const count = (login: string | undefined, weight: number) => {
		if (login) seen.set(login, (seen.get(login) ?? 0) + weight);
	};
	for (const issue of raw) {
		// Assignees matter most, since they decide who items go to.
		for (const a of issue.assignees ?? []) count(a.login, 1000);
		count(issue.user?.login, 1);
	}
	for (const list of comments.values()) {
		for (const comment of list) count(comment.user?.login, 1);
	}
	const userNames = new Map([...seen.keys()].map((login) => [login, login]));
	const userEmails = new Map<string, string>();
	const userAltNames = new Map<string, string>();
	const warnings: string[] = [];
	const ranked = [...seen].sort((a, b) => b[1] - a[1]).map(([login]) => login);
	// Without a token GitHub allows 60 requests an hour, too few to spend on profiles.
	const lookups = token ? ranked.slice(0, GITHUB_LIMITS.profiles) : [];
	for (const login of lookups) {
		try {
			const profile = await json(
				Profile,
				await request(`${GITHUB_API}/users/${encodeURIComponent(login)}`),
			);
			if (profile.email) userEmails.set(login, profile.email);
			if (profile.name) userAltNames.set(login, profile.name);
		} catch (error) {
			// A deleted account has no profile, which only costs the better match.
			if (
				!(error instanceof GithubImportError) ||
				error instanceof RateLimited
			) {
				throw error;
			}
		}
	}
	if (ranked.length > lookups.length) {
		warnings.push(
			`${ranked.length - lookups.length} GitHub user(s) are matched to people by their username only.`,
		);
	}

	// ---- Into the shared shape ----------------------------------------------------
	const labelColors = new Map<string, string>();
	const milestones = new Map<
		string,
		{ description: string; targetDate: string | null }
	>();
	const issues: GithubIssue[] = raw.map((issue) => {
		const labels = issue.labels.flatMap((label) => {
			const name = typeof label === "string" ? label : label.name;
			if (!name) return [];
			const color = typeof label === "string" ? null : label.color;
			if (color && /^[0-9a-f]{6}$/i.test(color)) {
				const key = name.trim().toLowerCase();
				if (!labelColors.has(key))
					labelColors.set(key, `#${color.toLowerCase()}`);
			}
			return [name];
		});
		if (issue.milestone && !milestones.has(issue.milestone.title)) {
			milestones.set(issue.milestone.title, {
				description: issue.milestone.description ?? "",
				targetDate: issue.milestone.due_on?.slice(0, 10) ?? null,
			});
		}
		const [assignee, ...otherAssignees] = (issue.assignees ?? []).map(
			(a) => a.login,
		);
		const closed = issue.state === "closed";
		const status = !closed
			? "Open"
			: issue.state_reason === "not_planned"
				? "Closed as not planned"
				: issue.state_reason === "duplicate"
					? "Closed as duplicate"
					: "Closed";
		const created = time(issue.created_at);
		return {
			key: `${projectKey}#${issue.number}`,
			number: issue.number,
			projectKey,
			id: String(issue.id),
			summary: issue.title,
			type: issue.type?.name ?? "",
			status,
			statusCategory: closed ? "Done" : "To Do",
			priority: null,
			description: issue.body ?? "",
			createdAt: created,
			updatedAt: time(issue.updated_at) ?? created,
			dueDate: null,
			estimate: null,
			assignee: assignee ?? null,
			assigneeId: assignee ?? null,
			reporter: issue.user?.login ?? null,
			reporterId: issue.user?.login ?? null,
			labels,
			sprints: [],
			milestone: issue.milestone?.title ?? null,
			url: issue.html_url,
			parentId: null,
			parentKey: null,
			comments: (comments.get(issue.number) ?? []).map((comment) => ({
				createdAt: time(comment.created_at),
				author: comment.user?.login ?? "ghost",
				body: comment.body ?? "",
			})),
			links: [],
			otherAssignees,
		};
	});

	if (issues.length === 0) {
		throw new GithubImportError(`${repo} has no issues to import.`);
	}

	return {
		projects: [
			{
				key: projectKey,
				name: repository.name,
				description: repository.description ?? "",
				idHint: repository.name,
			},
		],
		issues,
		userNames,
		userEmails,
		userAltNames,
		labelColors,
		milestones,
		warnings,
	};
}

const GITHUB_TYPES = new Map<string, DefaultIssueTypeName>([
	["bug", "Bug"],
	["task", "Task"],
	["feature", "Story"],
	["story", "Story"],
	["enhancement", "Story"],
	["epic", "Epic"],
]);

export const GITHUB_PROFILE: SourceProfile<GithubIssue> = {
	source: "github",
	name: "GitHub",
	// An organization's issue type when it has one, else a "bug" label.
	typeOf: (issue) =>
		GITHUB_TYPES.get(issue.type.trim().toLowerCase()) ??
		(issue.labels.some((label) => label.trim().toLowerCase() === "bug")
			? "Bug"
			: "Task"),
	priorityOf: () => "none",
	// GitHub's own markup (#123, @login) stays as text: the link back to the issue
	// keeps it readable.
	rewrite: (text) => text,
	footerLines: (issue) => {
		const lines: string[] = [];
		if (issue.type) lines.push(`GitHub type: ${issue.type.slice(0, 100)}`);
		if (issue.otherAssignees.length > 0) {
			lines.push(
				`Also assigned in GitHub: ${issue.otherAssignees.slice(0, 20).join(", ")}`,
			);
		}
		return lines;
	},
};
