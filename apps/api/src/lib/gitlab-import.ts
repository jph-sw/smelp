import type { DefaultIssueTypeName } from "@smelp/db";
import * as v from "valibot";
import { Day, daySpan, MAX_CYCLE_DAYS } from "./day";
import type { ImportData, ImportIssue, SourceProfile } from "./import-plan";

// Reads a GitLab project's issues through the REST API (gitlab.com or a
// self-managed instance) into ImportData. Nothing here touches the database, and
// the token only lives for the length of the fetch. Everything GitLab returns is
// untrusted text: it is only ever stored as text.

export const GITLAB_COM = "https://gitlab.com";

export const GITLAB_LIMITS = {
	issues: 20_000,
	comments: 100_000,
	/** The longest rate-limit wait sat out before giving up, in ms. */
	wait: 60_000,
	retries: 3,
	/** Cycle names are mapping keys, which are at most this long. */
	iterationName: 64,
} as const;

export class GitlabImportError extends Error {}
class RateLimited extends GitlabImportError {}

export type GitlabIssue = ImportIssue & {
	/** GitLab's own type: issue, incident, test_case or task. */
	issueType: string;
	/** Assignees after the first, who can't be assigned in smelp. */
	otherAssignees: string[];
	/** The weight when it doesn't fit an estimate. */
	weight: number | null;
	confidential: boolean;
};

export type GitlabProgress = {
	phase: "project" | "issues" | "comments";
	issues: number;
	comments: number;
	requests: number;
	/** When a rate-limit wait ends, in ms since the epoch. */
	waitingUntil: number | null;
};

/** An instance's address without a trailing slash or /api/v4, or null. */
export function parseBaseUrl(input: string | undefined): string | null {
	const text = input?.trim() || GITLAB_COM;
	const url = URL.parse(
		/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`,
	);
	if (!url || !/^https?:$/.test(url.protocol)) return null;
	if (url.username || url.password || url.search || url.hash) return null;
	const path = url.pathname.replace(/\/+$/, "").replace(/\/api\/v4$/i, "");
	return `${url.origin}${path}`;
}

const PATH_PART = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/;

/**
 * The project's full path ("group/sub/name"), from the path itself or the
 * project's address on the instance.
 */
export function parseProjectPath(
	input: string,
	baseUrl: string,
): string | null {
	let text = input.trim();
	if (/^https?:\/\//i.test(text)) {
		const url = URL.parse(text);
		const base = URL.parse(baseUrl);
		if (!url || !base || url.origin !== base.origin) return null;
		const prefix = base.pathname.replace(/\/+$/, "");
		if (!url.pathname.startsWith(`${prefix}/`)) return null;
		text = url.pathname.slice(prefix.length);
	}
	const parts = text
		.replace(/\/-\/.*$/, "")
		.replace(/\.git$/i, "")
		.replace(/^\/+|\/+$/g, "")
		.split("/");
	if (parts.length < 2 || parts.length > 20) return null;
	if (!parts.every((part) => PATH_PART.test(part) && !part.endsWith("."))) {
		return null;
	}
	return parts.join("/");
}

const User = v.object({
	username: v.string(),
	name: v.optional(v.nullable(v.string()), null),
});
const Label = v.union([
	v.string(),
	v.object({
		name: v.string(),
		color: v.optional(v.nullable(v.string()), null),
	}),
]);
const Project = v.object({
	id: v.number(),
	name: v.string(),
	path: v.string(),
	path_with_namespace: v.string(),
	description: v.optional(v.nullable(v.string()), null),
	issues_enabled: v.optional(v.nullable(v.boolean()), null),
});
const Issue = v.object({
	id: v.number(),
	iid: v.number(),
	title: v.string(),
	description: v.optional(v.nullable(v.string()), null),
	state: v.string(),
	web_url: v.string(),
	author: v.optional(v.nullable(User), null),
	assignees: v.optional(v.nullable(v.array(User)), null),
	labels: v.optional(v.array(Label), []),
	milestone: v.optional(
		v.nullable(
			v.object({
				title: v.string(),
				description: v.optional(v.nullable(v.string()), null),
				due_date: v.optional(v.nullable(v.string()), null),
			}),
		),
		null,
	),
	iteration: v.optional(
		v.nullable(
			v.object({
				title: v.optional(v.nullable(v.string()), null),
				start_date: v.optional(v.nullable(v.string()), null),
				due_date: v.optional(v.nullable(v.string()), null),
			}),
		),
		null,
	),
	weight: v.optional(v.nullable(v.number()), null),
	due_date: v.optional(v.nullable(v.string()), null),
	issue_type: v.optional(v.nullable(v.string()), null),
	confidential: v.optional(v.nullable(v.boolean()), null),
	user_notes_count: v.optional(v.nullable(v.number()), null),
	created_at: v.string(),
	updated_at: v.optional(v.nullable(v.string()), null),
});
const Note = v.object({
	body: v.optional(v.nullable(v.string()), null),
	author: v.optional(v.nullable(User), null),
	system: v.optional(v.nullable(v.boolean()), null),
	created_at: v.string(),
});

type Options = {
	project: string;
	/** The instance's address. gitlab.com when left out. */
	baseUrl?: string;
	token?: string;
	fetch?: (url: string, init: RequestInit) => Promise<Response>;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	signal?: AbortSignal;
	onProgress?: (progress: GitlabProgress) => void;
};

const time = (value: string | null | undefined) => {
	if (!value) return null;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? null : ms;
};

const day = (value: string | null | undefined) => {
	const text = value?.slice(0, 10) ?? null;
	return text && v.is(Day, text) ? text : null;
};

// The next page's number. GitLab names it in X-Next-Page, or in the Link header,
// whose address is the instance's own idea of its URL and isn't followed as such.
function nextPage(headers: Headers): string | null {
	const next = headers.get("x-next-page");
	if (next !== null) return /^\d+$/.test(next) ? next : null;
	for (const part of (headers.get("link") ?? "").split(",")) {
		const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
		const page =
			match && URL.parse(match[1] as string)?.searchParams.get("page");
		if (page && /^\d+$/.test(page)) return page;
	}
	return null;
}

export type GitlabData = ImportData<GitlabIssue> & {
	/** Iteration name -> its days, for the cycles made from iterations. */
	iterationDates: Map<string, { startDate: string; endDate: string }>;
};

export async function fetchGitlabProject(
	options: Options,
): Promise<GitlabData> {
	const baseUrl = parseBaseUrl(options.baseUrl);
	if (!baseUrl) {
		throw new GitlabImportError(
			"Give the GitLab address as https://gitlab.example.com.",
		);
	}
	const path = parseProjectPath(options.project, baseUrl);
	if (!path) {
		throw new GitlabImportError(
			'Give the project as "group/name", or its address on this GitLab.',
		);
	}
	const fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
	const sleep = options.sleep ?? ((ms) => Bun.sleep(ms));
	const now = options.now ?? Date.now;
	const token = options.token?.trim();
	const headers: Record<string, string> = {
		accept: "application/json",
		"user-agent": "smelp-import",
	};
	if (token) headers["private-token"] = token;
	const api = `${baseUrl}/api/v4`;

	const progress: GitlabProgress = {
		phase: "project",
		issues: 0,
		comments: 0,
		requests: 0,
		waitingUntil: null,
	};
	const report = () => options.onProgress?.({ ...progress });

	async function request(url: string): Promise<Response> {
		for (let attempt = 0; ; attempt++) {
			options.signal?.throwIfAborted();
			progress.requests++;
			let response: Response;
			try {
				// A redirect could carry the token somewhere else, so none is followed.
				response = await fetchFn(url, {
					headers,
					redirect: "manual",
					signal: options.signal,
				});
			} catch (error) {
				if (options.signal?.aborted) throw error;
				throw new GitlabImportError(`Couldn't reach ${baseUrl}.`);
			}
			if (response.ok) return response;

			const retryAfter = Number(response.headers.get("retry-after"));
			const reset = Number(response.headers.get("ratelimit-reset")) * 1000;
			if (response.status === 429) {
				const wait =
					retryAfter > 0
						? retryAfter * 1000
						: Math.max(0, reset - now()) + 1000;
				if (wait > GITLAB_LIMITS.wait || attempt >= GITLAB_LIMITS.retries) {
					throw new RateLimited(
						`GitLab's rate limit for ${token ? "this token" : "requests without a token"} is used up. Try again later${token ? "" : ", or add a token"}.`,
					);
				}
				progress.waitingUntil = now() + wait;
				report();
				await sleep(wait);
				progress.waitingUntil = null;
				report();
				continue;
			}
			if (response.status >= 500 && attempt < GITLAB_LIMITS.retries) {
				await sleep(1000 * (attempt + 1));
				continue;
			}
			if (response.status >= 300 && response.status < 400) {
				throw new GitlabImportError(
					`${baseUrl} redirected the request. Give the GitLab address it redirects to.`,
				);
			}
			if (response.status === 401) {
				throw new GitlabImportError(
					"GitLab didn't accept the token. Check it and try again.",
				);
			}
			if (response.status === 404) {
				throw new GitlabImportError(
					`GitLab has no project ${path}, or the token can't read it.`,
				);
			}
			if (response.status === 403) {
				throw new GitlabImportError(
					"GitLab refused the request. The token needs the read_api scope.",
				);
			}
			throw new GitlabImportError(
				`GitLab answered with status ${response.status}. Try again later.`,
			);
		}
	}

	async function json<T>(
		schema: v.GenericSchema<unknown, T>,
		response: Response,
	): Promise<T> {
		const body = await response.json().catch(() => undefined);
		const result = v.safeParse(schema, body);
		if (!result.success) {
			throw new GitlabImportError(
				"GitLab sent a reply this importer can't read.",
			);
		}
		return result.output;
	}

	async function* pages<T>(
		schema: v.GenericSchema<unknown, T>,
		first: string,
	): AsyncGenerator<T[]> {
		let page: string | null = "1";
		while (page) {
			const response = await request(`${first}&page=${page}`);
			yield await json(v.array(schema), response);
			const next = nextPage(response.headers);
			page = next && Number(next) > Number(page) ? next : null;
		}
	}

	report();
	const project = await json(
		Project,
		await request(`${api}/projects/${encodeURIComponent(path)}`),
	);
	if (project.issues_enabled === false) {
		throw new GitlabImportError("Issues are turned off in this project.");
	}
	const projectKey = project.path_with_namespace;
	const projectApi = `${api}/projects/${project.id}`;

	// ---- Issues -------------------------------------------------------------------
	progress.phase = "issues";
	report();
	const raw: v.InferOutput<typeof Issue>[] = [];
	for await (const page of pages(
		Issue,
		`${projectApi}/issues?scope=all&state=all&order_by=created_at&sort=asc&with_labels_details=true&per_page=100`,
	)) {
		raw.push(...page);
		if (raw.length > GITLAB_LIMITS.issues) {
			throw new GitlabImportError(
				`This project has more than ${GITLAB_LIMITS.issues.toLocaleString("en")} issues, more than one import takes.`,
			);
		}
		progress.issues = raw.length;
		report();
	}
	if (raw.length === 0) {
		throw new GitlabImportError(`${path} has no issues to import.`);
	}

	// ---- Comments: GitLab lists notes per issue, so only issues that have some -----
	progress.phase = "comments";
	report();
	const comments = new Map<number, v.InferOutput<typeof Note>[]>();
	for (const issue of raw) {
		if (!issue.user_notes_count) continue;
		const list: v.InferOutput<typeof Note>[] = [];
		for await (const page of pages(
			Note,
			`${projectApi}/issues/${issue.iid}/notes?sort=asc&order_by=created_at&per_page=100`,
		)) {
			// System notes ("changed the description") are history, not comments.
			for (const note of page) if (!note.system) list.push(note);
		}
		progress.comments += list.length;
		if (progress.comments > GITLAB_LIMITS.comments) {
			throw new GitlabImportError(
				`This project has more than ${GITLAB_LIMITS.comments.toLocaleString("en")} comments, more than one import takes.`,
			);
		}
		comments.set(issue.iid, list);
		report();
	}

	// ---- Into the shared shape ----------------------------------------------------
	const userNames = new Map<string, string>();
	const userAltNames = new Map<string, string>();
	const person = (user: v.InferOutput<typeof User> | null | undefined) => {
		if (!user) return null;
		userNames.set(user.username, user.username);
		if (user.name) userAltNames.set(user.username, user.name);
		return user.username;
	};
	const labelColors = new Map<string, string>();
	const milestones = new Map<
		string,
		{ description: string; targetDate: string | null }
	>();
	const iterationDates = new Map<
		string,
		{ startDate: string; endDate: string }
	>();
	const warnings: string[] = [];
	let undatedIterations = 0;
	let confidential = 0;

	const iterationOf = (issue: v.InferOutput<typeof Issue>) => {
		const iteration = issue.iteration;
		if (!iteration) return null;
		const startDate = day(iteration.start_date);
		const endDate = day(iteration.due_date);
		const name = (
			iteration.title?.trim() ||
			(startDate && endDate ? `${startDate} – ${endDate}` : "")
		).slice(0, GITLAB_LIMITS.iterationName);
		if (!name) {
			undatedIterations++;
			return null;
		}
		if (
			!iterationDates.has(name) &&
			startDate &&
			endDate &&
			endDate >= startDate &&
			daySpan(startDate, endDate) <= MAX_CYCLE_DAYS
		) {
			iterationDates.set(name, { startDate, endDate });
		}
		return name;
	};

	const issues: GitlabIssue[] = raw.map((issue) => {
		const labels = issue.labels.map((label) => {
			if (typeof label === "string") return label;
			const color = label.color?.toLowerCase();
			if (color && /^#[0-9a-f]{6}$/.test(color)) {
				const key = label.name.trim().toLowerCase();
				if (!labelColors.has(key)) labelColors.set(key, color);
			}
			return label.name;
		});
		if (issue.milestone && !milestones.has(issue.milestone.title)) {
			milestones.set(issue.milestone.title, {
				description: issue.milestone.description ?? "",
				targetDate: day(issue.milestone.due_date),
			});
		}
		const [assignee, ...otherAssignees] = (issue.assignees ?? []).map(
			(user) => person(user) as string,
		);
		const reporter = person(issue.author);
		const closed = issue.state === "closed";
		const weight = issue.weight ?? null;
		const fits = weight !== null && weight >= 0 && weight <= 1000;
		const iteration = iterationOf(issue);
		if (issue.confidential) confidential++;
		const created = time(issue.created_at);
		return {
			key: `${projectKey}#${issue.iid}`,
			number: issue.iid,
			projectKey,
			id: String(issue.id),
			summary: issue.title,
			type: issue.issue_type ?? "issue",
			issueType: issue.issue_type ?? "issue",
			status: closed ? "Closed" : "Open",
			statusCategory: closed ? "Done" : "To Do",
			priority: null,
			description: issue.description ?? "",
			createdAt: created,
			updatedAt: time(issue.updated_at) ?? created,
			dueDate: day(issue.due_date),
			estimate: fits ? weight : null,
			weight: fits ? null : weight,
			assignee: assignee ?? null,
			assigneeId: assignee ?? null,
			reporter,
			reporterId: reporter,
			labels,
			sprints: iteration ? [iteration] : [],
			milestone: issue.milestone?.title ?? null,
			url: issue.web_url,
			parentId: null,
			parentKey: null,
			comments: (comments.get(issue.iid) ?? []).map((note) => ({
				createdAt: time(note.created_at),
				author: person(note.author) ?? "ghost",
				body: note.body ?? "",
			})),
			links: [],
			otherAssignees,
			confidential: issue.confidential === true,
		};
	});

	if (undatedIterations > 0) {
		warnings.push(
			`${undatedIterations} work item(s) are in a GitLab iteration without a name or dates, and come across without a cycle.`,
		);
	}
	if (confidential > 0) {
		warnings.push(
			`${confidential} work item(s) are confidential in GitLab. Everyone who can see the smelp project can read them.`,
		);
	}

	return {
		projects: [
			{
				key: projectKey,
				name: project.name,
				description: project.description ?? "",
				idHint: project.path,
			},
		],
		issues,
		userNames,
		userAltNames,
		labelColors,
		milestones,
		iterationDates,
		warnings,
	};
}

export const GITLAB_PROFILE: SourceProfile<GitlabIssue> = {
	source: "gitlab",
	name: "GitLab",
	// GitLab's incidents are bugs. Plain issues have no type, so a "bug" label (or a
	// scoped "type::bug") decides.
	typeOf: (issue): DefaultIssueTypeName => {
		if (issue.issueType === "incident") return "Bug";
		const bug = issue.labels.some((label) =>
			/^(?:.*::)?bug$/.test(label.trim().toLowerCase()),
		);
		return bug ? "Bug" : "Task";
	},
	priorityOf: () => "none",
	// GitLab's own markup (#123, @username) stays as text: the link back to the
	// issue keeps it readable.
	rewrite: (text) => text,
	footerLines: (issue) => {
		const lines: string[] = [];
		if (issue.issueType !== "issue") {
			lines.push(`GitLab type: ${issue.issueType.slice(0, 100)}`);
		}
		if (issue.weight !== null) lines.push(`GitLab weight: ${issue.weight}`);
		if (issue.confidential) lines.push("Confidential in GitLab");
		if (issue.otherAssignees.length > 0) {
			lines.push(
				`Also assigned in GitLab: ${issue.otherAssignees.slice(0, 20).join(", ")}`,
			);
		}
		return lines;
	},
};
