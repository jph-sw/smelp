import { randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireIssueRead, requireProjectPermission } from "../lib/access";
import { webhookPath } from "../lib/github-webhook";
import { base } from "../orpc";

const sql = new DB().sqlite;

// owner/name, also taken from a pasted repository address.
const Repo = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(300),
	v.transform((value) =>
		value
			.replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
			.replace(/(\.git)?\/*$/, ""),
	),
	v.regex(
		/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/,
		"Enter the repository as owner/name",
	),
);

// Valibot runs every check, so this one also meets text url refused.
function isPlainAddress(value: string) {
	if (!URL.canParse(value)) return false;
	const url = new URL(value);
	return !url.search && !url.hash && !url.username && !url.password;
}

// A self-hosted forge's address, like https://git.example.com or one under a
// path, kept without a trailing slash.
const BaseUrl = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(300),
	v.url("Enter the forge's address, like https://git.example.com"),
	v.regex(/^https?:\/\//i, "Enter an http or https address"),
	v.check(isPlainAddress, "Enter the forge's address without a query or login"),
	v.transform((value) => value.replace(/\/+$/, "")),
);

// owner/name on Gitea or Forgejo, where names may hold dots and underscores. A
// pasted repository address gives its last two path segments.
const GiteaRepo = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(300),
	v.transform((value) => {
		const path = /^https?:\/\//i.test(value)
			? value.replace(/^https?:\/\/[^/]*/i, "")
			: value;
		const segments = path
			.replace(/(\.git)?\/*$/, "")
			.split("/")
			.filter(Boolean);
		return segments.length > 2
			? segments.slice(-2).join("/")
			: segments.join("/");
	}),
	v.regex(
		/^[A-Za-z0-9._-]{1,40}\/[A-Za-z0-9._-]{1,100}$/,
		"Enter the repository as owner/name",
	),
);

const GITLAB_COM = "https://gitlab.com";

const GitlabPath = v.pipe(
	v.string(),
	v.regex(
		/^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$/,
		"Enter the project as group/project",
	),
);

// group/project or group/subgroup/project. A pasted project address gives its
// path, and its GitLab's address when none is given.
function gitlabProject(repo: string, baseUrl: string | undefined) {
	let base = baseUrl;
	let path = repo.trim();
	if (base && path.toLowerCase().startsWith(`${base.toLowerCase()}/`)) {
		path = path.slice(base.length + 1);
	} else if (/^https?:\/\//i.test(path)) {
		const url = URL.parse(path);
		base ??= url?.origin;
		path = url?.pathname ?? path;
	}
	path = path
		.replace(/\/-\/.*$/, "")
		.replace(/(\.git)?\/*$/, "")
		.replace(/^\/+/, "");
	return { baseUrl: base ?? GITLAB_COM, repo: v.parse(GitlabPath, path) };
}

// Without a provider, a connection is a GitHub one, as before forges.
const ConnectInput = v.variant("provider", [
	v.object({
		projectId: v.string(),
		provider: v.optional(v.literal("github"), "github"),
		repo: Repo,
	}),
	v.object({
		projectId: v.string(),
		provider: v.literal("gitea"),
		baseUrl: BaseUrl,
		repo: GiteaRepo,
	}),
	v.object({
		projectId: v.string(),
		provider: v.literal("gitlab"),
		baseUrl: v.optional(BaseUrl),
		repo: v.pipe(v.string(), v.maxLength(300)),
	}),
]);

type Connection = Pick<
	tables["project_github_repo"],
	| "id"
	| "provider"
	| "baseUrl"
	| "repo"
	| "createdAt"
	| "openedStateId"
	| "mergedStateId"
>;

const columns = () =>
	sql`id, provider, baseUrl, repo, createdAt, openedStateId, mergedStateId`;

// The secret is left out on purpose: it is only shown when it is made.
const view = (connection: Connection) => ({
	id: connection.id,
	provider: connection.provider,
	baseUrl: connection.baseUrl,
	repo: connection.repo,
	/** The repository's page on its forge. */
	webUrl: `${connection.baseUrl ?? "https://github.com"}/${connection.repo}`,
	webhookPath: webhookPath(connection.provider, connection.id),
	createdAt: connection.createdAt,
	openedStateId: connection.openedStateId,
	mergedStateId: connection.mergedStateId,
});

const newSecret = () => randomBytes(32).toString("hex");

// A connection is changed through its project's admin permission.
async function requireConnection(headers: Headers, connectionId: string) {
	const found = (
		await sql`SELECT projectId FROM project_github_repo WHERE id = ${connectionId}`
	)[0] as Pick<tables["project_github_repo"], "projectId"> | undefined;
	if (!found) throw new ORPCError("NOT_FOUND");
	await requireProjectPermission(headers, found.projectId, "space:update");
	return found.projectId;
}

export const listGithubRepos = base
	.input(v.object({ projectId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:update",
			{ allowArchived: true },
		);
		const connections = (await sql`
			SELECT ${columns()} FROM project_github_repo
			WHERE projectId = ${input.projectId}
			ORDER BY createdAt, rowid
		`) as Connection[];
		return connections.map(view);
	});

export const connectGithubRepo = base
	.input(ConnectInput)
	.handler(async ({ input, context }) => {
		const { caller } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:update",
		);
		let place: { baseUrl: string | null; repo: string };
		if (input.provider === "gitlab") {
			try {
				place = gitlabProject(input.repo, input.baseUrl);
			} catch (error) {
				if (!(error instanceof v.ValiError)) throw error;
				throw new ORPCError("BAD_REQUEST", { message: error.message });
			}
		} else {
			place = {
				baseUrl: input.provider === "gitea" ? input.baseUrl : null,
				repo: input.repo,
			};
		}
		const connection: tables["project_github_repo"] = {
			id: crypto.randomUUID(),
			projectId: input.projectId,
			provider: input.provider,
			...place,
			secret: newSecret(),
			createdBy: caller.userId,
			createdAt: Date.now(),
			openedStateId: null,
			mergedStateId: null,
		};
		const inserted = await sql`
			INSERT INTO project_github_repo ${sql(connection)}
			ON CONFLICT (projectId, repo) DO NOTHING
			RETURNING id
		`;
		if (inserted.length === 0) {
			throw new ORPCError("CONFLICT", {
				message: "This repository is already connected to the project",
			});
		}
		return { ...view(connection), secret: connection.secret };
	});

export const regenerateGithubSecret = base
	.input(v.object({ connectionId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireConnection(context.headers, input.connectionId);
		const secret = newSecret();
		const connection = (
			await sql`
			UPDATE project_github_repo SET secret = ${secret}
			WHERE id = ${input.connectionId}
			RETURNING ${columns()}
		`
		)[0] as Connection | undefined;
		if (!connection) throw new ORPCError("NOT_FOUND");
		return { ...view(connection), secret };
	});

// Both rules are off (null) until a project admin picks a state for them. Each
// repository has its own, so a docs repository can leave items where they are.
export const updateGithubStateRules = base
	.input(
		v.object({
			connectionId: v.string(),
			openedStateId: v.nullable(v.string()),
			mergedStateId: v.nullable(v.string()),
		}),
	)
	.handler(async ({ input, context }) => {
		const projectId = await requireConnection(
			context.headers,
			input.connectionId,
		);
		const chosen = [input.openedStateId, input.mergedStateId].filter(
			(id): id is string => id !== null,
		);
		if (chosen.length > 0) {
			const found = (await sql`
				SELECT id FROM state
				WHERE projectId = ${projectId} AND id IN ${sql(chosen)}
			`) as Pick<tables["state"], "id">[];
			if (chosen.some((id) => !found.some((state) => state.id === id))) {
				throw new ORPCError("BAD_REQUEST", {
					message: "This state doesn't belong to the project",
				});
			}
		}
		const connection = (
			await sql`
			UPDATE project_github_repo SET
				openedStateId = ${input.openedStateId},
				mergedStateId = ${input.mergedStateId}
			WHERE id = ${input.connectionId}
			RETURNING ${columns()}
		`
		)[0] as Connection | undefined;
		if (!connection) throw new ORPCError("NOT_FOUND");
		return view(connection);
	});

// What was already linked stays on the work items.
export const disconnectGithubRepo = base
	.input(v.object({ connectionId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireConnection(context.headers, input.connectionId);
		await sql`DELETE FROM project_github_repo WHERE id = ${input.connectionId}`;
		return { connectionId: input.connectionId };
	});

export const findGithubRefs = base
	.input(v.object({ issueId: v.string() }))
	.handler(async ({ input, context }) => {
		const { issue } = await requireIssueRead(context.headers, input.issueId);
		return (await sql`
			SELECT * FROM issue_github_ref
			WHERE issueId = ${issue.id}
			ORDER BY
				CASE kind WHEN 'pull_request' THEN 0 WHEN 'branch' THEN 1 ELSE 2 END,
				updatedAt DESC,
				rowid DESC
		`) as tables["issue_github_ref"][];
	});
