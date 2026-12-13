import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createRouterClient, ORPCError } from "@orpc/server";
import { DEFAULTS, Utils } from "@smelp/db";
import { z } from "zod";
import { router } from "../router";
import { requireUser } from "./access";
import { appUrl } from "./app-url";
import { attachmentResponse } from "./attachments";
import { CORS_HEADERS, protectedResourceMetadataUrl } from "./oauth";
import { allPages } from "./pages";
import { RateLimiter } from "./rate-limit";
import { version } from "./version";
import { parseRequiredFields } from "./workflow-required-fields";

const { logger } = new Utils();

// Generous for an agent working through a task, which makes calls back to back.
const requestsByIp = new RateLimiter(300, 60 * 1000);

const apiFor = (headers: Headers, ip: string) =>
	createRouterClient(router, { context: { headers, ip } });
type Api = ReturnType<typeof apiFor>;

type State = Awaited<ReturnType<Api["states"]["find"]>>[number];
type Resolution = Awaited<ReturnType<Api["resolutions"]["find"]>>[number];
type Member = Awaited<ReturnType<Api["projectMembers"]["find"]>>[number];
type Label = Awaited<ReturnType<Api["labels"]["find"]>>[number];
type IssueTemplate = Awaited<ReturnType<Api["issueTemplates"]["find"]>>[number];
type Cycle = Awaited<ReturnType<Api["cycles"]["find"]>>[number];
type Module = Awaited<ReturnType<Api["modules"]["find"]>>[number];
type Release = Awaited<ReturnType<Api["releases"]["find"]>>[number];
type GithubRef = Awaited<ReturnType<Api["githubRefs"]["find"]>>[number];
type Field = Awaited<ReturnType<Api["customFields"]["find"]>>[number];
type StoredFieldValue = string | number | boolean | string[];

// The header tells an MCP client where to start signing in with OAuth (RFC 9728).
const unauthorized = (base: string, tokenSent: boolean) =>
	new Response(
		"Sign in through your MCP client, which opens a browser, or send an API token from your account page as Authorization: Bearer smelp_...",
		{
			status: 401,
			headers: {
				"WWW-Authenticate": `Bearer ${tokenSent ? 'error="invalid_token", ' : ""}resource_metadata="${protectedResourceMetadataUrl(base)}"`,
			},
		},
	);

// Only a bearer token is accepted, so a browser's cookie can never make these
// calls, and any site may make them. A preflight carries no token, so it is
// answered before the token check.
export async function mcpResponse(
	request: Request,
	ip: string,
): Promise<Response> {
	if (request.method === "OPTIONS") {
		return new Response(null, { status: 204, headers: CORS_HEADERS });
	}
	const response = await limitedResponse(request, ip);
	for (const [name, value] of Object.entries(CORS_HEADERS)) {
		response.headers.set(name, value);
	}
	return response;
}

async function limitedResponse(request: Request, ip: string) {
	const { allowed, retryAfterSeconds } = requestsByIp.consume(ip);
	if (allowed) return authorizedResponse(request, ip);
	return Response.json(
		{
			jsonrpc: "2.0",
			error: { code: -32000, message: "Too many requests" },
			id: null,
		},
		{ status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
	);
}

async function authorizedResponse(
	request: Request,
	ip: string,
): Promise<Response> {
	const base = appUrl(request);
	const authorization = request.headers.get("authorization");
	if (authorization === null) return unauthorized(base, false);
	const headers = new Headers({ authorization });
	try {
		await requireUser(headers);
	} catch (error) {
		if (error instanceof ORPCError && error.code === "UNAUTHORIZED") {
			return unauthorized(base, true);
		}
		throw error;
	}

	// Stateless: every request stands alone, so there is no stream to open or session to end.
	if (request.method !== "POST") {
		return Response.json(
			{
				jsonrpc: "2.0",
				error: { code: -32000, message: "Method not allowed" },
				id: null,
			},
			{ status: 405, headers: { Allow: "POST" } },
		);
	}

	const server = createServer(apiFor(headers, ip), base, headers);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
	});
	await server.connect(transport);
	try {
		return await transport.handleRequest(request);
	} finally {
		await server.close();
	}
}

function errorText(error: unknown) {
	if (!(error instanceof ORPCError)) {
		logger.error("MCP tool call failed", error);
		return "Something went wrong";
	}
	const issues: { message: string }[] = error.data?.issues ?? [];
	return [error.message, ...issues.map((issue) => issue.message)].join(": ");
}

async function respond(work: () => Promise<unknown>): Promise<CallToolResult> {
	try {
		return { content: [{ type: "text", text: JSON.stringify(await work()) }] };
	} catch (error) {
		return {
			content: [{ type: "text", text: errorText(error) }],
			isError: true,
		};
	}
}

const invalid = (message: string) => new ORPCError("BAD_REQUEST", { message });

const same = (a: string, b: string) =>
	a.trim().toLowerCase() === b.trim().toLowerCase();

function stateNamed(states: State[], name: string, project: string) {
	const state = states.find((candidate) => same(candidate.name, name));
	if (state) return state;
	throw invalid(
		`No state "${name}" in ${project}. Valid states: ${states.map((s) => s.name).join(", ")}`,
	);
}

function resolutionNamed(
	resolutions: Resolution[],
	name: string,
	project: string,
) {
	const resolution = resolutions.find((candidate) =>
		same(candidate.name, name),
	);
	if (resolution) return resolution;
	throw invalid(
		resolutions.length === 0
			? `${project} has no resolutions. A project admin adds them in project settings, under States.`
			: `No resolution "${name}" in ${project}. Resolutions: ${resolutions.map((r) => r.name).join(", ")}`,
	);
}

function labelsNamed(labels: Label[], names: string[], project: string) {
	const ids = names.map((name) => {
		const label = labels.find((candidate) => same(candidate.name, name));
		if (label) return label.id;
		throw invalid(
			labels.length === 0
				? `${project} has no labels. A project admin adds them in project settings.`
				: `No label "${name}" in ${project}. Labels: ${labels.map((l) => l.name).join(", ")}`,
		);
	});
	return [...new Set(ids)];
}

function templateNamed(
	templates: IssueTemplate[],
	name: string,
	project: string,
) {
	const template = templates.find((candidate) => same(candidate.name, name));
	if (template) return template;
	throw invalid(
		templates.length === 0
			? `${project} has no work item templates. A project admin adds them in project settings.`
			: `No template "${name}" in ${project}. Templates: ${templates.map((t) => t.name).join(", ")}`,
	);
}

function cycleNamed(cycles: Cycle[], name: string, project: string) {
	if (cycles.length === 0) {
		throw invalid(
			`${project} has no cycles. A project admin adds them on the project's Cycles page.`,
		);
	}
	const options = cycles.map((cycle) => cycle.name).join(", ");
	if (same(name, "current")) {
		const current = cycles.find((cycle) => cycle.status === "current");
		if (current) return current;
		throw invalid(`${project} has no current cycle. Cycles: ${options}`);
	}
	const matches = cycles.filter((cycle) => same(cycle.name, name));
	if (matches.length === 1) return matches[0] as Cycle;
	throw invalid(
		matches.length === 0
			? `No cycle "${name}" in ${project}. Cycles: ${options}`
			: `More than one cycle in ${project} is named "${name}". A project admin can rename one on the project's Cycles page.`,
	);
}

function moduleNamed(modules: Module[], name: string, project: string) {
	const module = modules.find((candidate) => same(candidate.name, name));
	if (module) return module;
	throw invalid(
		modules.length === 0
			? `${project} has no modules. A project admin adds them on the project's Modules page.`
			: `No module "${name}" in ${project}. Modules: ${modules.map((m) => m.name).join(", ")}`,
	);
}

function releaseNamed(releases: Release[], name: string, project: string) {
	const release = releases.find((candidate) => same(candidate.name, name));
	if (release) return release;
	throw invalid(
		releases.length === 0
			? `${project} has no releases. A project admin adds them with create_release or on the project's Releases page.`
			: `No release "${name}" in ${project}. Releases: ${releases.map((r) => r.name).join(", ")}`,
	);
}

const releasesNamed = (
	releases: Release[],
	names: string[],
	project: string,
) => [
	...new Set(names.map((name) => releaseNamed(releases, name, project).id)),
];

const memberName = (members: Member[], userId: string | null) =>
	userId === null
		? null
		: (members.find((member) => member.userId === userId)?.displayName ??
			"a former member");

function memberNamed(members: Member[], name: string, project: string) {
	const matches = members.filter((member) =>
		[member.displayName, member.fullName, member.email].some(
			(value) => value !== undefined && same(value, name),
		),
	);
	if (matches.length === 1) return matches[0] as Member;
	const options = members.map((member) => member.displayName).join(", ");
	throw invalid(
		matches.length === 0
			? `No member "${name}" in ${project}. Members: ${options}`
			: `More than one member matches "${name}". Use their email instead.`,
	);
}

// Values as people read them: option names, member names, and the stored value otherwise.
function fieldValue(
	field: Field,
	value: StoredFieldValue | undefined,
	members: Member[],
) {
	if (value === undefined) return null;
	const optionName = (id: string) =>
		field.options.find((option) => option.id === id)?.name;
	switch (field.type) {
		case "select":
			return optionName(value as string) ?? null;
		case "multi_select": {
			const names = (value as string[]).flatMap((id) => optionName(id) ?? []);
			return names.length === 0 ? null : names;
		}
		case "person":
			return memberName(members, value as string);
		default:
			return value;
	}
}

function fieldsView(
	fields: Field[],
	values: Record<string, StoredFieldValue>,
	members: Member[],
) {
	return Object.fromEntries(
		fields.map((field) => [
			field.name,
			fieldValue(field, values[field.id], members),
		]),
	);
}

const fieldView = (field: Field) => ({
	name: field.name,
	type: field.type,
	options: field.options.map((option) => option.name),
});

type FieldInput = string | number | boolean | string[] | null;

function optionNamed(field: Field, name: string) {
	const option = field.options.find(
		(candidate) => same(candidate.name, name) || candidate.id === name,
	);
	if (option) return option.id;
	throw invalid(
		`${field.name}: no option "${name}". Options: ${field.options.map((o) => o.name).join(", ")}`,
	);
}

// Turns one value given by name into what the API stores, so agents never handle ids.
function fieldInput(
	field: Field,
	value: FieldInput,
	members: Member[],
	project: string,
): StoredFieldValue | null {
	if (value === null) return null;
	const expected = (what: string) => invalid(`${field.name}: expected ${what}`);
	switch (field.type) {
		case "number":
			if (typeof value === "string" && value.trim() !== "") {
				const number = Number(value);
				if (Number.isFinite(number)) return number;
			}
			if (typeof value !== "number") throw expected("a number");
			return value;
		case "checkbox":
			if (typeof value === "string") {
				if (["true", "yes"].includes(value.trim().toLowerCase())) return true;
				if (["false", "no"].includes(value.trim().toLowerCase())) return false;
			}
			if (typeof value !== "boolean") throw expected("true or false");
			return value;
		case "select":
			if (typeof value !== "string") throw expected("an option's name");
			return value.trim() === "" ? null : optionNamed(field, value);
		case "multi_select": {
			const names = typeof value === "string" ? [value] : value;
			if (!Array.isArray(names)) throw expected("a list of option names");
			return names
				.filter((name) => name.trim() !== "")
				.map((name) => optionNamed(field, name));
		}
		case "person":
			if (typeof value !== "string") {
				throw expected("a member's name or email");
			}
			return value.trim() === ""
				? null
				: memberNamed(members, value, project).userId;
		default:
			if (typeof value === "number" && field.type === "text") {
				return String(value);
			}
			if (typeof value !== "string") throw expected("text");
			return value;
	}
}

/** Field values by name, as agents pass them, turned into values by field id. */
function fieldsInput(
	fields: Field[],
	input: Record<string, FieldInput>,
	members: Member[],
	project: string,
) {
	const byId: Record<string, StoredFieldValue | null> = {};
	for (const [name, value] of Object.entries(input)) {
		const field = fields.find((candidate) => same(candidate.name, name));
		if (!field) {
			throw invalid(
				fields.length === 0
					? `${project} has no fields. A project admin adds them in project settings.`
					: `No field "${name}" in ${project}. Fields: ${fields.map((f) => f.name).join(", ")}`,
			);
		}
		byId[field.id] = fieldInput(field, value, members, project);
	}
	return byId;
}

const date = (timestamp: number) => new Date(timestamp).toISOString();

// An item can collect a commit for every push that names it, so only the latest
// ones are listed, with a count of the rest.
const MAX_COMMITS = 10;

// The refs come newest first within each kind.
function developmentView(refs: GithubRef[]) {
	const commits = refs.filter((ref) => ref.kind === "commit");
	return {
		pullRequests: refs.flatMap((ref) =>
			ref.kind === "pull_request"
				? [
						{
							number: Number(ref.ref),
							title: ref.title,
							url: ref.url,
							state: ref.state,
							repo: ref.repo,
						},
					]
				: [],
		),
		branches: refs
			.filter((ref) => ref.kind === "branch")
			.map((ref) => ({ name: ref.ref, url: ref.url, repo: ref.repo })),
		commits: commits.slice(0, MAX_COMMITS).map((ref) => ({
			sha: ref.ref,
			title: ref.title,
			author: ref.author,
			url: ref.url,
			repo: ref.repo,
		})),
		moreCommits: Math.max(0, commits.length - MAX_COMMITS),
	};
}

const cycleView = (cycle: Cycle) => ({
	name: cycle.name,
	status: cycle.status,
	startDate: cycle.startDate,
	endDate: cycle.endDate,
	goal: cycle.goal,
	progress: cycle.progress,
	velocity: cycle.velocity,
});

const moduleView = (module: Module) => ({
	name: module.name,
	description: module.description,
	lead: module.leadName,
	targetDate: module.targetDate,
	progress: module.progress,
});

const labelView = (label: Label) => ({ name: label.name, color: label.color });

type Approvals = NonNullable<Awaited<ReturnType<Api["approvals"]["find"]>>>;

const approvalsView = (approvals: Approvals | null) =>
	approvals && {
		state: approvals.stateName,
		required: approvals.required,
		approved: approvals.approved,
		declined: approvals.declined,
		blockedReason: approvals.blockedReason,
		canDecide: approvals.canDecide,
		approvers: approvals.approvers.map((approver) => ({
			name: approver.displayName,
			decision: approver.decision,
			comment: approver.comment,
			decidedAt: approver.decidedAt === null ? null : date(approver.decidedAt),
		})),
	};

const releaseView = (release: Release) => ({
	name: release.name,
	status: release.status,
	startDate: release.startDate,
	releaseDate: release.releaseDate,
	description: release.description,
});

const Key = z
	.string()
	.describe('A work item\'s key, its project key and number, like "ABC-12"');
const ProjectKey = z.string().describe('A project\'s key, like "ABC"');
const StateName = z
	.string()
	.describe('A state (board column) name, like "In Progress"');
const AssigneeName = z
	.string()
	.describe(
		"A project member's display name, full name or email, as list_members gives them",
	);
const Markdown = z.string().describe("Markdown");
const DueDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.describe(
		'The day the work item should be done by, as YYYY-MM-DD, like "2026-11-20"',
	);
const Estimate = z
	.number()
	.min(0)
	.max(1000)
	.describe("Story points, any number from 0 to 1000, like 3 or 0.5");
const LabelNames = z
	.array(z.string())
	.max(50)
	.describe(
		"Label names from list_labels. The list replaces the item's labels, and an empty list removes them all, so to add a label pass the item's current labels plus the new one.",
	);
const CycleName = z
	.string()
	.describe(
		'A cycle\'s name from list_cycles, or "current" for the cycle running today. "current" always means the running cycle, even when another cycle is named "current".',
	);
const ModuleName = z.string().describe("A module's name from list_modules");
const ReleaseName = z.string().describe("A release's name from list_releases");
const FixReleaseNames = z
	.array(z.string())
	.max(50)
	.describe(
		"The releases that ship the work, by name from list_releases. The list replaces the item's fix releases, and an empty list removes them all.",
	);
const AffectsReleaseNames = z
	.array(z.string())
	.max(50)
	.describe(
		"The releases a bug was found in, by name from list_releases. The list replaces the item's affected releases, and an empty list removes them all.",
	);
const IssueType = z
	.string()
	.min(1)
	.max(40)
	.describe(
		'The kind of work item, by name from list_issue_types, like "Bug". New items get the project\'s first type, Task by default, unless you say otherwise.',
	);
const FieldValues = z
	.record(
		z.string(),
		z.union([
			z.string(),
			z.number(),
			z.boolean(),
			z.array(z.string()),
			z.null(),
		]),
	)
	.describe(
		'Custom field values by field name, as list_fields gives them, like {"Customer": "Acme", "Score": 3}. Text, url and date (YYYY-MM-DD) fields take text, a number field a number, a checkbox true or false, a select an option\'s name, a multi select a list of option names, and a person field a project member\'s display name, full name or email. Null clears a field.',
	);
const IssuePriority = z
	.enum(DEFAULTS.ISSUE_PRIORITIES)
	.describe(
		"How urgent the work is. New items have none unless you say otherwise.",
	);

function createServer(api: Api, appUrl: string, headers: Headers) {
	const server = new McpServer({ name: "smelp", version });
	const itemUrl = (workspaceId: string, key: string) =>
		`${appUrl}/${workspaceId}/browse/${key}`;

	async function projectContext(projectKey: string) {
		const [project, states, members] = await Promise.all([
			api.project.find({ projectId: projectKey }),
			api.states.find({ projectId: projectKey }),
			api.projectMembers.find({ projectId: projectKey }),
		]);
		return { project, states, members };
	}

	async function workItem(key: string) {
		const issue = await api.issue.find({ issueId: key });
		const [
			{ states, members },
			comments,
			relations,
			labels,
			cycle,
			module,
			children,
			links,
			refs,
			fields,
			releases,
			resolutions,
			approvals,
		] = await Promise.all([
			projectContext(issue.projectId),
			allPages(api.comments.find, { issueId: issue.id }),
			api.issueRelations.find({ issueId: issue.id }),
			api.labels.find({ projectId: issue.projectId }),
			issue.cycleId ? api.cycles.findOne({ id: issue.cycleId }) : null,
			issue.moduleId ? api.modules.get({ id: issue.moduleId }) : null,
			api.issues.findChildren({ issueId: issue.id }),
			api.links.find({ issueId: issue.id }),
			api.githubRefs.find({ issueId: issue.id }),
			api.customFields.find({ projectId: issue.projectId }),
			api.releases.find({ projectId: issue.projectId }),
			api.resolutions.find({ projectId: issue.projectId }),
			api.approvals.find({ issueId: issue.id }),
		]);
		const releaseName = new Map(
			releases.map((release) => [release.id, release.name]),
		);
		const labelName = new Map(labels.map((label) => [label.id, label.name]));
		const stateName = (id: string) =>
			states.find((state) => state.id === id)?.name ?? null;
		return {
			key: issue.id,
			title: issue.title,
			type: issue.type,
			priority: issue.priority,
			state: stateName(issue.state),
			resolution:
				resolutions.find((resolution) => resolution.id === issue.resolutionId)
					?.name ?? null,
			assignee: memberName(members, issue.assignee),
			project: issue.projectId,
			parent: issue.parentId,
			subItems: children.map((child) => ({
				key: child.id,
				title: child.title,
				type: child.type,
				state: stateName(child.state),
			})),
			dueDate: issue.dueDate,
			labels: issue.labelIds.flatMap((id) => labelName.get(id) ?? []),
			estimate: issue.estimate,
			cycle: cycle?.name ?? null,
			module: module?.name ?? null,
			fixReleases: issue.fixReleaseIds.flatMap(
				(id) => releaseName.get(id) ?? [],
			),
			affectsReleases: issue.affectsReleaseIds.flatMap(
				(id) => releaseName.get(id) ?? [],
			),
			fields: fieldsView(fields, issue.customFields, members),
			approvals: approvalsView(approvals),
			url: itemUrl(issue.workspaceId, issue.id),
			createdBy: issue.createdByName,
			createdAt: date(issue.createdAt),
			updatedAt: date(issue.updatedAt),
			description: issue.description,
			relations: relations.map(relationView),
			links: links.map(linkView),
			development: developmentView(refs),
			comments: comments.map((comment) => ({
				id: comment.id,
				replyTo: comment.replyToId,
				author: comment.authorName,
				createdAt: date(comment.createdAt),
				body: comment.body,
			})),
		};
	}

	async function workspaceIds() {
		return (await api.workspaces.find()).map((workspace) => workspace.id);
	}

	async function savedSearches(workspace?: string) {
		const ids = workspace ? [workspace] : await workspaceIds();
		const { user } = await api.auth.me();
		const lists = await Promise.all(
			ids.map((workspaceId) => api.savedSearches.find({ workspaceId })),
		);
		return lists
			.flat()
			.map((search) => ({ ...search, mine: search.userId === user.id }));
	}

	// Names aren't unique, so your own search wins over one shared with you, and
	// two that still tie are named back rather than picked between.
	async function findSavedSearchByName(name: string) {
		const named = (await savedSearches()).filter((search) =>
			same(search.name, name),
		);
		const mine = named.filter((search) => search.mine);
		const candidates = mine.length > 0 ? mine : named;
		const [only, ...others] = candidates;
		if (!only) {
			throw invalid(
				`No saved search is named "${name}". list_saved_searches gives their names.`,
			);
		}
		if (others.length > 0) {
			throw invalid(
				`${candidates.length} saved searches are named "${name}", in ${candidates.map((search) => search.workspaceId).join(", ")}. Pass the query instead.`,
			);
		}
		return only;
	}

	server.registerTool(
		"whoami",
		{
			annotations: { readOnlyHint: true },
			description:
				"Who you act as in smelp. Everything you do appears under this person's name.",
		},
		() =>
			respond(async () => {
				const { user } = await api.auth.me();
				return {
					name: user.displayName,
					fullName: user.fullName,
					email: user.email,
				};
			}),
	);

	server.registerTool(
		"list_workspaces",
		{
			description: "The workspaces you belong to.",
			annotations: { readOnlyHint: true },
		},
		() =>
			respond(async () =>
				(await api.workspaces.find()).map((workspace) => ({
					id: workspace.id,
					name: workspace.name,
				})),
			),
	);

	server.registerTool(
		"create_workspace",
		{
			description:
				"Create a workspace and become its admin. Its id is made from the name, and is what list_projects and create_project take as workspace.",
			inputSchema: {
				name: z.string().describe("2 to 32 characters"),
			},
		},
		({ name }) =>
			respond(async () => {
				const workspace = await api.workspace.create({ name });
				return { id: workspace.id, name: workspace.name };
			}),
	);

	server.registerTool(
		"list_projects",
		{
			annotations: { readOnlyHint: true },
			description:
				"Projects you can see. Their keys prefix work item keys. Archived projects are read-only.",
			inputSchema: {
				workspace: z
					.string()
					.optional()
					.describe("A workspace id. Leave out for all your workspaces."),
			},
		},
		({ workspace }) =>
			respond(async () => {
				const ids = workspace ? [workspace] : await workspaceIds();
				const lists = await Promise.all(
					ids.map((workspaceId) => api.projects.find({ workspaceId })),
				);
				return lists.flat().map((project) => ({
					key: project.id,
					name: project.name,
					description: project.description,
					workspace: project.workspaceId,
					archived: project.isArchived,
					member: project.isMember,
				}));
			}),
	);

	server.registerTool(
		"create_project",
		{
			description:
				"Create a project in a workspace and become its admin. It starts with the states Backlog, Todo, In Progress and Done.",
			inputSchema: {
				workspace: z.string().describe("A workspace id"),
				key: z
					.string()
					.describe(
						'The project key that prefixes its work item keys: 2 to 5 characters, an uppercase letter then uppercase letters or digits, like "ABC" or "WEB2". No other project on this smelp can have it.',
					),
				name: z.string().describe("2 to 32 characters"),
				description: z.string().optional(),
				access: z
					.enum(["public", "private"])
					.optional()
					.describe(
						"Defaults to public. A public project lets people outside it read it, but only while its workspace and this smelp are public too.",
					),
			},
		},
		({ workspace, key, name, description, access }) =>
			respond(async () => {
				const project = await api.project.create({
					id: key,
					name,
					description: description ?? "",
					access: access ?? "public",
					icon: "AppWindowIcon",
					workspaceId: workspace,
				});
				return {
					key: project.id,
					name: project.name,
					description: project.description,
					workspace: project.workspaceId,
					archived: false,
					member: true,
				};
			}),
	);

	server.registerTool(
		"list_states",
		{
			annotations: { readOnlyHint: true },
			description:
				"A project's states, the columns of its board, in board order. The group says what a state means: backlog, unstarted, started, completed or cancelled. movableBy says who may move work items into it: everyone who can write, admins (project admins only), assignee (the item's assignee and project admins) or members (the people its admins named, and project admins). requiredFields lists what a work item must have before it can enter the state: assignee, estimate, dueDate, priority (other than none), label, description, cycle or module. It is empty when the state asks for nothing.",
			inputSchema: { project: ProjectKey },
		},
		({ project }) =>
			respond(async () =>
				(await api.states.find({ projectId: project })).map((state) => ({
					name: state.name,
					group: state.group,
					default: Boolean(state.isDefault),
					movableBy: state.movableBy,
					requiredFields: parseRequiredFields(state.requiredFields),
				})),
			),
	);

	server.registerTool(
		"list_labels",
		{
			annotations: { readOnlyHint: true },
			description:
				"A project's labels, by name. Work items take these names as labels. Project admins add labels with create_label or in project settings.",
			inputSchema: { project: ProjectKey },
		},
		({ project }) =>
			respond(async () =>
				(await api.labels.find({ projectId: project })).map(labelView),
			),
	);

	server.registerTool(
		"list_issue_types",
		{
			annotations: { readOnlyHint: true },
			description:
				"A project's work item types, like Task, Bug, Story and Epic, in its order. Work items take a type by its name. Kind says what a type means: epic for types whose items group other items, bug for types that can name the releases they affect, and standard for every other type.",
			inputSchema: { project: ProjectKey },
		},
		({ project }) =>
			respond(async () =>
				(await api.issueTypes.find({ projectId: project })).map(
					({ name, kind }) => ({ name, kind }),
				),
			),
	);

	server.registerTool(
		"list_fields",
		{
			annotations: { readOnlyHint: true },
			description:
				"A project's custom fields, in the order the project lists them, with their type: text, number, date, select, multi_select, person, url or checkbox. Options are the choices of a select or multi select field, and empty for other types. get_work_item shows an item's values under fields, and create_work_item and update_work_item take values by field name. Project admins add fields in project settings.",
			inputSchema: { project: ProjectKey },
		},
		({ project }) =>
			respond(async () =>
				(await api.customFields.find({ projectId: project })).map(fieldView),
			),
	);

	server.registerTool(
		"list_cycles",
		{
			annotations: { readOnlyHint: true },
			description:
				"A project's cycles (sprints), oldest first. Status is upcoming, current or completed, and at most one cycle is current. Progress counts the cycle's work items by state group, and its points sum their estimates, leaving cancelled items out of the total. Velocity is what a completed cycle committed to and completed, frozen when it ended, and null for other cycles.",
			inputSchema: { project: ProjectKey },
		},
		({ project }) =>
			respond(async () =>
				(await api.cycles.find({ projectId: project })).map(cycleView),
			),
	);

	server.registerTool(
		"list_cycle_work_items",
		{
			annotations: { readOnlyHint: true },
			description:
				"The work items in one of a project's cycles, in the project's backlog order, top first.",
			inputSchema: { project: ProjectKey, cycle: CycleName },
		},
		({ project: projectKey, cycle: cycleName }) =>
			respond(async () => {
				const [{ project, states, members }, cycles, items] = await Promise.all(
					[
						projectContext(projectKey),
						api.cycles.find({ projectId: projectKey }),
						allPages(api.issues.find, { projectId: projectKey }),
					],
				);
				const cycle = cycleNamed(cycles, cycleName, project.id);
				return items
					.filter((item) => item.cycleId === cycle.id)
					.map((item) => ({
						key: item.id,
						title: item.title,
						state:
							states.find((state) => state.id === item.state)?.name ?? null,
						assignee: memberName(members, item.assignee),
						estimate: item.estimate,
					}));
			}),
	);

	server.registerTool(
		"list_modules",
		{
			annotations: { readOnlyHint: true },
			description:
				"A project's modules, the larger pieces of work its items group into. Progress counts the module's work items as done, in progress, not started or cancelled, and its points sum their estimates, leaving cancelled items out of the total.",
			inputSchema: { project: ProjectKey },
		},
		({ project }) =>
			respond(async () =>
				(await api.modules.find({ projectId: project })).map(moduleView),
			),
	);

	server.registerTool(
		"list_releases",
		{
			annotations: { readOnlyHint: true },
			description:
				"A project's releases (versions), in the order the project lists them. Status is unreleased, released or archived. Dates are YYYY-MM-DD, or null when not set. Work items take these names as fixReleases (the release that ships the work) and affectsReleases (where a bug was found), and list_work_items filters by them.",
			inputSchema: { project: ProjectKey },
		},
		({ project }) =>
			respond(async () =>
				(await api.releases.find({ projectId: project })).map(releaseView),
			),
	);

	server.registerTool(
		"list_members",
		{
			annotations: { readOnlyHint: true },
			description:
				"A project's members. Their name, full name or email is what assignee takes, and the email is the one that never matches two people. Email is left out when you read a public project you aren't a member of.",
			inputSchema: { project: ProjectKey },
		},
		({ project }) =>
			respond(async () =>
				(await api.projectMembers.find({ projectId: project })).map(
					(member) => ({
						name: member.displayName,
						fullName: member.fullName,
						email: member.email,
						role: member.role,
					}),
				),
			),
	);

	server.registerTool(
		"list_work_items",
		{
			annotations: { readOnlyHint: true },
			description:
				"A project's work items in its backlog order, top first, a page at a time. Every filter you pass must match. Release matches an item's fix releases. Total counts the items that match the filters, and nextOffset is the offset of the next page, or null on the last one.",
			inputSchema: {
				project: ProjectKey,
				state: StateName.optional(),
				assignee: AssigneeName.nullable()
					.optional()
					.describe(
						"A project member's display name, full name or email, as list_members gives them, or null for items no one is assigned",
					),
				cycle: CycleName.optional(),
				module: ModuleName.optional(),
				release: ReleaseName.nullable()
					.optional()
					.describe(
						"A release's name from list_releases, for items with it as a fix release, or null for items with no fix release",
					),
				limit: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.describe("Items per page, 1 to 100. Defaults to 50."),
				offset: z
					.number()
					.int()
					.min(0)
					.optional()
					.describe("How many matching items to skip. Defaults to 0."),
			},
		},
		({
			project: projectKey,
			state: stateName,
			assignee,
			cycle: cycleName,
			module: moduleName,
			release: releaseName,
			limit = 50,
			offset = 0,
		}) =>
			respond(async () => {
				const [{ project, states, members }, cycles, modules, releases, items] =
					await Promise.all([
						projectContext(projectKey),
						cycleName !== undefined
							? api.cycles.find({ projectId: projectKey })
							: [],
						moduleName !== undefined
							? api.modules.find({ projectId: projectKey })
							: [],
						typeof releaseName === "string"
							? api.releases.find({ projectId: projectKey })
							: [],
						allPages(api.issues.find, { projectId: projectKey }),
					]);
				const stateId =
					stateName === undefined
						? undefined
						: stateNamed(states, stateName, project.id).id;
				const assigneeId =
					typeof assignee === "string"
						? memberNamed(members, assignee, project.id).userId
						: assignee;
				const cycleId =
					cycleName === undefined
						? undefined
						: cycleNamed(cycles, cycleName, project.id).id;
				const moduleId =
					moduleName === undefined
						? undefined
						: moduleNamed(modules, moduleName, project.id).id;
				const releaseId =
					typeof releaseName === "string"
						? releaseNamed(releases, releaseName, project.id).id
						: releaseName;
				const matching = items.filter(
					(item) =>
						(stateId === undefined || item.state === stateId) &&
						(assigneeId === undefined || item.assignee === assigneeId) &&
						(cycleId === undefined || item.cycleId === cycleId) &&
						(moduleId === undefined || item.moduleId === moduleId) &&
						(releaseId === undefined ||
							(releaseId === null
								? item.fixReleaseIds.length === 0
								: item.fixReleaseIds.includes(releaseId))),
				);
				const end = offset + limit;
				return {
					total: matching.length,
					nextOffset: end < matching.length ? end : null,
					items: matching.slice(offset, end).map((item) => ({
						key: item.id,
						title: item.title,
						type: item.type,
						priority: item.priority,
						state:
							states.find((state) => state.id === item.state)?.name ?? null,
						assignee: memberName(members, item.assignee),
						estimate: item.estimate,
						dueDate: item.dueDate,
						parent: item.parentId,
					})),
				};
			}),
	);

	server.registerTool(
		"search_work_items",
		{
			annotations: { readOnlyHint: true },
			description:
				"Find work items whose key is exactly the text, whose title contains it, or whose title, description or comments contain all its words (a word also matches longer words it starts), at most 50. The query can also hold filters, alone or with text: assignee:me, assignee:<name or email>, assignee:none, label:<name>, state:<name>, type:<name> (a work item type, like type:Bug), priority:<none|low|medium|high|urgent>, project:<KEY>, cycle:<name>, cycle:current (the cycle running today), cycle:none, module:<name>, module:none, release:<name> (a fix release), release:none (no fix release), affects:<name> (an affected release), affects:none, reporter:me or reporter:<name or email> (who created it), watcher:me or watcher:<name or email>, parent:<KEY>, parent:none, resolution:<name> (why a closed item was closed, like resolution:Duplicate), resolution:none (no resolution: the item is open), created:<day>, updated:<day>, due:<day> and completed:<day> (the day it last entered a completed state; only items completed now match), where a day is a UTC day as YYYY-MM-DD, today, or days or weeks from today like -7d or +2w, optionally after <, <=, > or >=, like created:>=2026-11-01, updated:>=-7d or due:<=+1w, estimate:<points> (optionally after <, <=, > or >=, like estimate:>=3) and estimate:none, is:open (not completed or cancelled), is:overdue (open, due before today in UTC), is:blocked (open, and an open item blocks it), is:blocking (open, and it blocks an open item), is:awaiting-my-approval (in a state that needs approval, where you are an approver and haven't approved or declined yet), has:attachment, has:comment, state-group:<backlog|unstarted|started|completed|cancelled>, and field:<name>=<value> for a custom field (an option by name, a person by name, email or me, a checkbox by yes or no, a number, a YYYY-MM-DD day, or exact text ignoring case). Quote a value with spaces, like state:\"In Progress\", and a field name or value the same way, like field:\"Customer tier\"=Gold. The same filter twice matches either value, and so does the same field twice, except the day filters and estimate:, whose bounds all apply so two make a range; different filters all apply. OR (uppercase) between filters or groups matches either side, and parentheses group, like (type:bug priority:urgent) OR assignee:me; filters side by side bind tighter than OR, and the same filter twice in separate groups must match both. A minus before a filter or a group leaves out what it matches, like -label:bug, -is:open or -(type:bug priority:low); a minus before plain text, like -bug, is just text. Plain text always applies to the whole search, so it can't take an OR, and a search with no filters is all text. An unclosed parenthesis, a ) without a (, or an OR without a filter or group on each side is an error. A name or parent key nothing matches is an error. sort:<field>, or sort:-<field> for descending, orders the whole result by priority, due, created, updated, estimate or rank; items with no due day or estimate come last either way. It isn't a filter: it goes outside parentheses, never after a minus or next to an OR, at most once per search, and a search of only sort: lists every item in that order. Without it, within one project they come in the project's backlog order, top first, and across projects, newest changes first. Instead of a query, pass savedSearch with the name of a saved search from list_saved_searches to run its query in its workspace.",
			inputSchema: {
				query: z.string().min(2).max(200).optional(),
				savedSearch: z
					.string()
					.optional()
					.describe(
						"A saved search's name, as list_saved_searches gives it, in place of query",
					),
				project: ProjectKey.optional().describe(
					"Only search this project, by key",
				),
			},
		},
		({ query: typed, savedSearch, project }) =>
			respond(async () => {
				if ((typed === undefined) === (savedSearch === undefined)) {
					throw invalid("Pass either query or savedSearch.");
				}
				const saved = savedSearch
					? await findSavedSearchByName(savedSearch)
					: undefined;
				const query = saved ? saved.query : (typed ?? "");
				const ids = project
					? [(await api.project.find({ projectId: project })).workspaceId]
					: saved
						? [saved.workspaceId]
						: await workspaceIds();
				if (saved && !ids.includes(saved.workspaceId)) {
					throw invalid(
						`The saved search "${saved.name}" is in another workspace than project ${project}.`,
					);
				}
				const settled = await Promise.allSettled(
					ids.map((workspaceId) =>
						api.issues.search({
							workspaceId,
							query,
							projectId: project,
							order: project ? "rank" : "updated",
						}),
					),
				);
				// A label or member named in the query may live in only one of the
				// caller's workspaces, so a workspace that doesn't know it is skipped.
				const rejected = settled.filter(
					(result) => result.status === "rejected",
				);
				const fatal = rejected.find(
					({ reason }) =>
						!(reason instanceof ORPCError && reason.code === "BAD_REQUEST"),
				);
				const items = settled.flatMap((result) =>
					result.status === "fulfilled" ? result.value : [],
				);
				if (fatal) throw fatal.reason;
				if (rejected.length === settled.length && rejected[0]) {
					throw rejected[0].reason;
				}
				if (!project) items.sort((a, b) => b.updatedAt - a.updatedAt);
				return items.slice(0, 50).map((item) => ({
					key: item.id,
					title: item.title,
					state: item.stateName,
					assignee: item.assigneeName,
					project: item.projectId,
				}));
			}),
	);

	server.registerTool(
		"list_saved_searches",
		{
			annotations: { readOnlyHint: true },
			description:
				"Saved searches in your workspaces: your own and the ones shared with the workspace, by name. Query is the search they run, in search_work_items' query language, and search_work_items takes the name as savedSearch. Shared is whether every workspace member sees it, and mine whether you saved it.",
			inputSchema: {
				workspace: z
					.string()
					.optional()
					.describe(
						"A workspace's id, as list_workspaces gives it. Leave out for every workspace you belong to.",
					),
			},
		},
		({ workspace }) =>
			respond(async () =>
				(await savedSearches(workspace)).map((search) => ({
					name: search.name,
					query: search.query,
					workspace: search.workspaceId,
					shared: search.shared === 1,
					mine: search.mine,
				})),
			),
	);

	server.registerTool(
		"list_my_work_items",
		{
			annotations: { readOnlyHint: true },
			description:
				"Work items assigned to you that aren't completed or cancelled, outside archived projects.",
		},
		() =>
			respond(async () => {
				const ids = await workspaceIds();
				const lists = await Promise.all(
					ids.map((workspaceId) =>
						allPages(api.issues.findMine, { workspaceId }),
					),
				);
				return lists
					.flat()
					.sort((a, b) => b.updatedAt - a.updatedAt)
					.map((item) => ({
						key: item.id,
						title: item.title,
						state: item.stateName,
						project: item.projectId,
						url: itemUrl(item.workspaceId, item.id),
					}));
			}),
	);

	server.registerTool(
		"get_work_item",
		{
			annotations: { readOnlyHint: true },
			description:
				"A work item with its state, resolution (why a completed or cancelled item was closed, like Done, Won't do or Duplicate, else null), parent, sub-items, labels, cycle, module, fix releases (the releases that ship it) and affected releases (where a bug was found), by name, custom fields, Markdown description, related items, links, development and Markdown comments, oldest comment first. Each comment has an id, and replyTo is the id of the earlier comment it answers, or null. Development lists the pull requests (with state open, merged or closed), branches and commits that a connected repository linked to the item by naming its key. Commits are the 10 most recent, and moreCommits counts the rest. Approvals is null unless the item's state asks for sign-off before the item moves on; then it has the state, how many approvals it takes, the approved and declined counts, blockedReason (why it can't move on yet, or null), canDecide (whether you are one of its approvers), and each approver by name with their decision (approved, declined or null), comment and decidedAt. Fields has every custom field of the project by name, null where the item has no value: an option's name for a select, a list of option names for a multi select, a member's display name for a person field, true or false for a checkbox, and the text, number, URL or date (YYYY-MM-DD) otherwise.",
			inputSchema: { key: Key },
		},
		({ key }) => respond(() => workItem(key)),
	);

	server.registerTool(
		"create_work_item",
		{
			description:
				"Create a work item in a project. It starts in the project's default state unless you name one, assigned to the project's default assignee (if it has one) unless you name an assignee, and in no cycle, module or release unless you name one. Name a template to start from one of the project's work item templates: its type, description, priority, labels and field values apply wherever you don't pass your own. Fields sets custom field values by name. fixReleases and affectsReleases take release names from list_releases, archived ones included. A state with requiredFields (see list_states) can only be created in when you pass those fields too; otherwise it fails and names them.",
			inputSchema: {
				project: ProjectKey,
				title: z.string(),
				description: Markdown.optional(),
				type: IssueType.optional(),
				priority: IssuePriority.optional(),
				state: StateName.optional(),
				assignee: AssigneeName.optional(),
				dueDate: DueDate.optional(),
				estimate: Estimate.optional(),
				labels: LabelNames.optional(),
				cycle: CycleName.optional(),
				module: ModuleName.optional(),
				fixReleases: FixReleaseNames.optional(),
				affectsReleases: AffectsReleaseNames.optional(),
				parent: Key.optional().describe(
					'The key of the work item to put this one under, like an epic\'s, such as "ABC-7". It must be in the same project.',
				),
				template: z
					.string()
					.optional()
					.describe(
						"A work item template's name, as set in the project's settings. An unknown name fails with the project's template names.",
					),
				fields: FieldValues.optional(),
			},
		},
		({
			project: projectKey,
			title,
			description,
			type,
			priority,
			state,
			assignee,
			dueDate,
			estimate,
			labels,
			cycle,
			module,
			fixReleases,
			affectsReleases,
			parent,
			template: templateName,
			fields: fieldValues,
		}) =>
			respond(async () => {
				const { project, states, members } = await projectContext(projectKey);
				const template = templateName
					? templateNamed(
							await api.issueTemplates.find({ projectId: project.id }),
							templateName,
							project.id,
						)
					: undefined;
				const initial = state
					? stateNamed(states, state, project.id)
					: (states.find((candidate) => candidate.isDefault) ?? states[0]);
				if (!initial) throw invalid(`${project.id} has no states`);
				const labelIds = labels
					? labels.length > 0
						? labelsNamed(
								await api.labels.find({ projectId: project.id }),
								labels,
								project.id,
							)
						: []
					: (template?.labelIds ?? []);
				const cycleId = cycle
					? cycleNamed(
							await api.cycles.find({ projectId: project.id }),
							cycle,
							project.id,
						).id
					: undefined;
				const moduleId = module
					? moduleNamed(
							await api.modules.find({ projectId: project.id }),
							module,
							project.id,
						).id
					: undefined;
				const releases =
					fixReleases?.length || affectsReleases?.length
						? await api.releases.find({ projectId: project.id })
						: [];
				const fixReleaseIds = fixReleases
					? releasesNamed(releases, fixReleases, project.id)
					: undefined;
				const affectsReleaseIds = affectsReleases
					? releasesNamed(releases, affectsReleases, project.id)
					: undefined;
				const customFields = {
					...template?.customFields,
					...(fieldValues
						? fieldsInput(
								await api.customFields.find({ projectId: project.id }),
								fieldValues,
								members,
								project.id,
							)
						: {}),
				};
				const created = await api.issue.create({
					projectId: project.id,
					workspaceId: project.workspaceId,
					title,
					description: description ?? template?.description ?? "",
					state: initial.id,
					type: type ?? template?.type,
					priority: priority ?? template?.priority,
					assignee: assignee
						? memberNamed(members, assignee, project.id).userId
						: undefined,
					dueDate,
					estimate,
					cycleId,
					moduleId,
					parentId: parent,
					customFields,
					labelIds,
					fixReleaseIds,
					affectsReleaseIds,
				});
				return workItem(created.id);
			}),
	);

	server.registerTool(
		"update_work_item",
		{
			description:
				"Change a work item. Only the fields you pass change. A description replaces the whole old one, and so does a list of labels. Null clears an assignee, due date, estimate, cycle, module or parent. fixReleases and affectsReleases each replace that list of releases, by name from list_releases, and an empty list clears it. Fields sets custom field values by name: fields you leave out keep their values, and null clears one. To reorder the project's backlog, pass before or after with another item's key: the item moves directly above or below it, and nothing else about it changes. A project can limit which states an item may move to from its current one; a move it doesn't allow fails, and the error names the states the item can move to. A state can need approval: an item in it can't move to a later state (further right on the board) until enough of its approvers approved it in smelp and none declined, and the error says what is missing. Moving it back to an earlier state is always allowed and clears its approvals. A state can limit who may move items into it (see movableBy in list_states); a refused move says who can. A state can require fields before an item enters it (requiredFields in list_states): a move without them fails and names them, and passing them in the same call moves it. A completed or cancelled item has a resolution saying why: moving one into such a state without a resolution gives it the project's default (Duplicate for an item marked as a duplicate, else the project's first), and moving it back to an open state clears it.",
			inputSchema: {
				key: Key,
				title: z.string().optional(),
				description: Markdown.optional(),
				type: IssueType.optional(),
				priority: IssuePriority.optional(),
				state: StateName.optional(),
				resolution: z
					.string()
					.optional()
					.describe(
						'Why the item was closed, by name from the project\'s resolutions, like "Won\'t do" or "Duplicate". Only for an item that is, or with state moves, in a completed or cancelled state.',
					),
				assignee: AssigneeName.nullable()
					.optional()
					.describe(
						"A project member's display name, full name or email, or null to unassign",
					),
				dueDate: DueDate.nullable()
					.optional()
					.describe(
						'The day the work item should be done by, as YYYY-MM-DD, like "2026-11-20", or null to remove it',
					),
				estimate: Estimate.nullable()
					.optional()
					.describe(
						"Story points, any number from 0 to 1000, like 3 or 0.5, or null to remove the estimate",
					),
				labels: LabelNames.optional(),
				cycle: CycleName.nullable()
					.optional()
					.describe(
						'A cycle\'s name from list_cycles, "current" for the cycle running today, or null to take the item out of its cycle. "current" always means the running cycle, even when another cycle is named "current".',
					),
				module: ModuleName.nullable()
					.optional()
					.describe(
						"A module's name from list_modules, or null to take the item out of its module",
					),
				fixReleases: FixReleaseNames.optional(),
				affectsReleases: AffectsReleaseNames.optional(),
				parent: Key.nullable()
					.optional()
					.describe(
						'The key of the work item to put this one under, like an epic\'s, such as "ABC-7", in the same project, or null to move it back to the top level',
					),
				before: Key.optional().describe(
					"Put this item directly above this other item's key in the project's backlog order. Pass before or after, not both.",
				),
				after: Key.optional().describe(
					"Put this item directly below this other item's key in the project's backlog order. Pass before or after, not both.",
				),
				fields: FieldValues.optional(),
			},
		},
		({
			key,
			title,
			description,
			type,
			priority,
			state,
			resolution,
			assignee,
			dueDate,
			estimate,
			labels,
			cycle,
			module,
			fixReleases,
			affectsReleases,
			parent,
			before,
			after,
			fields: fieldValues,
		}) =>
			respond(async () => {
				const issue = await api.issue.find({ issueId: key });
				const { states, members } = await projectContext(issue.projectId);
				const labelIds =
					labels === undefined
						? undefined
						: labelsNamed(
								await api.labels.find({ projectId: issue.projectId }),
								labels,
								issue.projectId,
							);
				const cycleId =
					cycle === undefined || cycle === null
						? cycle
						: cycleNamed(
								await api.cycles.find({ projectId: issue.projectId }),
								cycle,
								issue.projectId,
							).id;
				const moduleId =
					module === undefined || module === null
						? module
						: moduleNamed(
								await api.modules.find({ projectId: issue.projectId }),
								module,
								issue.projectId,
							).id;
				const releases =
					fixReleases?.length || affectsReleases?.length
						? await api.releases.find({ projectId: issue.projectId })
						: [];
				const fixReleaseIds = fixReleases
					? releasesNamed(releases, fixReleases, issue.projectId)
					: undefined;
				const affectsReleaseIds = affectsReleases
					? releasesNamed(releases, affectsReleases, issue.projectId)
					: undefined;
				const customFields = fieldValues
					? fieldsInput(
							await api.customFields.find({ projectId: issue.projectId }),
							fieldValues,
							members,
							issue.projectId,
						)
					: undefined;
				const resolutionId =
					resolution === undefined
						? undefined
						: resolutionNamed(
								await api.resolutions.find({ projectId: issue.projectId }),
								resolution,
								issue.projectId,
							).id;
				// Labels first, so a state that asks for a label accepts the move.
				if (labelIds !== undefined && state !== undefined) {
					await api.issue.setLabels({ id: issue.id, labelIds });
				}
				await api.issue.update({
					id: issue.id,
					title,
					description,
					type,
					priority,
					state:
						state === undefined
							? undefined
							: stateNamed(states, state, issue.projectId).id,
					assignee:
						assignee === undefined || assignee === null
							? assignee
							: memberNamed(members, assignee, issue.projectId).userId,
					dueDate,
					estimate,
					cycleId,
					moduleId,
					parentId: parent,
					before,
					after,
					customFields,
					fixReleaseIds,
					affectsReleaseIds,
					resolutionId,
				});
				if (labelIds !== undefined && state === undefined) {
					await api.issue.setLabels({ id: issue.id, labelIds });
				}
				return workItem(issue.id);
			}),
	);

	server.registerTool(
		"move_work_item",
		{
			description:
				"Move a work item to another project in the same workspace. It gets a new key from that project, and its old key keeps finding it. Comments, activity, links, attachments and related items come along. It lands in the state of the same kind, and fails if the target project doesn't let you move items into that state. It keeps only labels the target has by the same name, and leaves its cycle, module and parent behind. Its sub-items stay where they are, as top-level items. The target state's required fields don't stop the move; they apply to its next one. An assignee or watcher who isn't a member of the target project is dropped.",
			inputSchema: {
				key: Key,
				project: ProjectKey.describe(
					'The key of the project to move it to, like "ABC"',
				),
			},
		},
		({ key, project }) =>
			respond(async () => {
				const issue = await api.issue.find({ issueId: key });
				const moved = await api.issue.move({
					id: issue.id,
					projectId: project,
				});
				return workItem(moved.id);
			}),
	);

	server.registerTool(
		"add_comment",
		{
			description:
				"Comment on a work item. The body is Markdown, like a description. To answer an earlier comment on the same item, pass its id (from get_work_item) as replyTo: its author is told about the reply.",
			inputSchema: {
				key: Key,
				body: z.string(),
				replyTo: z
					.string()
					.optional()
					.describe("The id of an earlier comment on the same item"),
			},
		},
		({ key, body, replyTo }) =>
			respond(async () => {
				// Finding it first follows the key of an item that moved.
				const issue = await api.issue.find({ issueId: key });
				const comment = await api.comments.create({
					issueId: issue.id,
					body,
					replyToId: replyTo,
				});
				return {
					key: issue.id,
					id: comment.id,
					replyTo: comment.replyToId,
					createdAt: date(comment.createdAt),
					body: comment.body,
				};
			}),
	);

	const decide = (
		key: string,
		decision: "approved" | "declined",
		comment?: string,
	) =>
		respond(async () => {
			// Finding it first follows the key of an item that moved.
			const issue = await api.issue.find({ issueId: key });
			return approvalsView(
				await api.approvals.decide({ issueId: issue.id, decision, comment }),
			);
		});

	server.registerTool(
		"approve_work_item",
		{
			description:
				"Approve a work item in its current state, when that state asks for sign-off before items move on and you are one of its approvers (get_work_item's approvals.canDecide). Approving again, or after declining, replaces your earlier decision. Returns the item's approvals, the same as get_work_item's.",
			inputSchema: {
				key: Key,
				comment: z.string().optional().describe("Up to 1000 characters"),
			},
		},
		({ key, comment }) => decide(key, "approved", comment),
	);

	server.registerTool(
		"decline_work_item",
		{
			description:
				"Decline a work item in its current state, when that state asks for sign-off and you are one of its approvers. The item can't move on until you approve it, though it can still move back. Declining again, or after approving, replaces your earlier decision. Returns the item's approvals, the same as get_work_item's.",
			inputSchema: {
				key: Key,
				comment: z
					.string()
					.describe("Why you decline it, up to 1000 characters"),
			},
		},
		({ key, comment }) => decide(key, "declined", comment),
	);

	registerRelationAndLinkTools(server, api);
	registerPlanningTools(server, api);
	registerInboxAndActivityTools(server, api, itemUrl);
	registerAttachmentTools(server, api, appUrl, headers);

	return server;
}

type Relation = Awaited<ReturnType<Api["issueRelations"]["find"]>>[number];
type Link = Awaited<ReturnType<Api["links"]["find"]>>[number];

const relationView = (relation: Relation) => ({
	kind: relation.kind,
	key: relation.issue.id,
	title: relation.issue.title,
	state: relation.issue.stateName,
});

const linkView = (link: Link) => ({ url: link.url, title: link.title });

const RelationKind = z
	.enum(["blocks", "blocked_by", "relates", "duplicates", "duplicated_by"])
	.describe(
		'How the item relates to the other one, read from the item: "blocks", "blocked_by", "relates", "duplicates" (the item is a duplicate of the other) or "duplicated_by". The other item sees the inverse.',
	);
const OtherKey = Key.describe(
	'The other work item\'s key, like "ABC-12". It can be in another project of the same workspace.',
);
const LinkUrl = z.string().describe("An http or https URL");

// The links API stores a URL the way the URL parser writes it, so a URL to
// remove is compared in that form.
function parsedUrl(url: string) {
	try {
		return new URL(url.trim()).href;
	} catch {
		return url.trim();
	}
}

function registerRelationAndLinkTools(server: McpServer, api: Api) {
	// Finding an item first follows the key of one that moved.
	const itemKey = async (key: string) =>
		(await api.issue.find({ issueId: key })).id;

	const relationsOf = async (issueId: string) =>
		(await api.issueRelations.find({ issueId })).map(relationView);

	const linksOf = async (issueId: string) =>
		(await api.links.find({ issueId })).map(linkView);

	server.registerTool(
		"add_relation",
		{
			description:
				"Relate a work item to another one, like SMELP-3 blocks SMELP-12. Two items have at most one relation between them, so relating an already related pair fails and names the relation they have. Returns the item's relations, the same as get_work_item's.",
			inputSchema: { key: Key, kind: RelationKind, other: OtherKey },
		},
		({ key, kind, other }) =>
			respond(async () => {
				const [issueId, relatedId] = await Promise.all([
					itemKey(key),
					itemKey(other),
				]);
				await api.issueRelations.add({ issueId, relatedId, kind });
				return relationsOf(issueId);
			}),
	);

	server.registerTool(
		"remove_relation",
		{
			description:
				"Remove the relation between a work item and another one, whichever way it points. Returns the item's remaining relations.",
			inputSchema: { key: Key, other: OtherKey },
		},
		({ key, other }) =>
			respond(async () => {
				const [issueId, relatedId] = await Promise.all([
					itemKey(key),
					itemKey(other),
				]);
				const relation = (await api.issueRelations.find({ issueId })).find(
					(candidate) => candidate.issue.id === relatedId,
				);
				if (!relation) {
					throw invalid(`${issueId} isn't related to ${relatedId}`);
				}
				await api.issueRelations.remove({ issueId, id: relation.id });
				return relationsOf(issueId);
			}),
	);

	server.registerTool(
		"list_links",
		{
			annotations: { readOnlyHint: true },
			description:
				"A work item's links, like a spec or a design, oldest first. A link with no title shows its URL instead.",
			inputSchema: { key: Key },
		},
		({ key }) => respond(async () => linksOf(await itemKey(key))),
	);

	server.registerTool(
		"add_link",
		{
			description:
				"Add a link to a work item, like a spec or a design. Returns the item's links, oldest first.",
			inputSchema: {
				key: Key,
				url: LinkUrl,
				title: z
					.string()
					.max(200)
					.optional()
					.describe("Up to 200 characters. Leave out to show the URL instead."),
			},
		},
		({ key, url, title }) =>
			respond(async () => {
				const issueId = await itemKey(key);
				await api.links.create({ issueId, url, title });
				return linksOf(issueId);
			}),
	);

	server.registerTool(
		"remove_link",
		{
			description:
				"Remove a link from a work item by its URL, as list_links gives it. If the item has that URL more than once, every one goes. Returns the item's remaining links.",
			inputSchema: { key: Key, url: LinkUrl },
		},
		({ key, url }) =>
			respond(async () => {
				const issueId = await itemKey(key);
				const target = parsedUrl(url);
				const matching = (await api.links.find({ issueId })).filter(
					(link) => link.url === target || link.url === url,
				);
				if (matching.length === 0) {
					throw invalid(`${issueId} has no link to ${url}`);
				}
				for (const link of matching) await api.links.delete({ id: link.id });
				return linksOf(issueId);
			}),
	);
}

const Day = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.describe('A day as YYYY-MM-DD, between 1970 and 2100, like "2026-11-20"');
const NewCycleName = z.string().describe("Up to 64 characters");
const CycleGoal = z
	.string()
	.describe("What the cycle should achieve, up to 500 characters");
const NewModuleName = z
	.string()
	.describe("Up to 80 characters, unique in the project");
const ModuleDescription = z.string().describe("Up to 2000 characters");
const NewReleaseName = z
	.string()
	.describe("Up to 80 characters, unique in the project ignoring case");
const ReleaseDescription = z.string().describe("Up to 2000 characters");
const LeadName = AssigneeName.describe(
	"The project member who leads the module: their display name, full name or email, as list_members gives them",
);
const TargetDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.describe(
		'The day the module should be done by, as YYYY-MM-DD, like "2026-12-31"',
	);

// Creating and changing these needs project admin, like on the web, and the
// procedures check that and validate names and dates the way the web app does.
function registerPlanningTools(server: McpServer, api: Api) {
	const leadId = async (project: string, name: string | null | undefined) => {
		if (name === undefined || name === null) return name;
		const members = await api.projectMembers.find({ projectId: project });
		return memberNamed(members, name, project).userId;
	};

	server.registerTool(
		"create_cycle",
		{
			description:
				"Add a cycle (sprint) to a project. Needs project admin. The end date is on or after the start date, at most 366 days later, and the cycle can't overlap another cycle of the project. Returns the cycle, the same as list_cycles gives it.",
			inputSchema: {
				project: ProjectKey,
				name: NewCycleName,
				startDate: Day,
				endDate: Day,
				goal: CycleGoal.optional(),
			},
		},
		({ project, name, startDate, endDate, goal }) =>
			respond(async () =>
				cycleView(
					await api.cycles.create({
						projectId: project,
						name,
						startDate,
						endDate,
						goal,
					}),
				),
			),
	);

	server.registerTool(
		"update_cycle",
		{
			description:
				"Change a project's cycle. Needs project admin. Only the fields you pass change. The dates follow the same rules as create_cycle. Returns the cycle, the same as list_cycles gives it.",
			inputSchema: {
				project: ProjectKey,
				cycle: CycleName,
				name: NewCycleName.optional(),
				startDate: Day.optional(),
				endDate: Day.optional(),
				goal: CycleGoal.nullable()
					.optional()
					.describe(
						"What the cycle should achieve, up to 500 characters, or null to clear it",
					),
			},
		},
		({ project, cycle: cycleName, name, startDate, endDate, goal }) =>
			respond(async () => {
				const cycles = await api.cycles.find({ projectId: project });
				const cycle = cycleNamed(cycles, cycleName, project);
				return cycleView(
					await api.cycles.update({
						id: cycle.id,
						name,
						startDate,
						endDate,
						goal,
					}),
				);
			}),
	);

	server.registerTool(
		"create_module",
		{
			description:
				"Add a module to a project, a larger piece of work its items group into. Needs project admin. Returns the module, the same as list_modules gives it.",
			inputSchema: {
				project: ProjectKey,
				name: NewModuleName,
				description: ModuleDescription.optional(),
				lead: LeadName.optional(),
				targetDate: TargetDate.optional(),
			},
		},
		({ project, name, description, lead, targetDate }) =>
			respond(async () =>
				moduleView(
					await api.modules.create({
						projectId: project,
						name,
						description,
						leadId: await leadId(project, lead),
						targetDate,
					}),
				),
			),
	);

	server.registerTool(
		"update_module",
		{
			description:
				"Change a project's module. Needs project admin. Only the fields you pass change, and null clears the lead or target date. Returns the module, the same as list_modules gives it.",
			inputSchema: {
				project: ProjectKey,
				module: ModuleName,
				name: NewModuleName.optional(),
				description: ModuleDescription.optional(),
				lead: LeadName.nullable()
					.optional()
					.describe(
						"The project member who leads the module, by display name, full name or email, or null for no lead",
					),
				targetDate: TargetDate.nullable()
					.optional()
					.describe(
						'The day the module should be done by, as YYYY-MM-DD, like "2026-12-31", or null to remove it',
					),
			},
		},
		({ project, module: moduleName, name, description, lead, targetDate }) =>
			respond(async () => {
				const modules = await api.modules.find({ projectId: project });
				const module = moduleNamed(modules, moduleName, project);
				return moduleView(
					await api.modules.update({
						id: module.id,
						name,
						description,
						leadId: await leadId(project, lead),
						targetDate,
					}),
				);
			}),
	);

	server.registerTool(
		"create_release",
		{
			description:
				'Add a release (a version, like "2.4") to a project, at the end of its list and unreleased. Needs project admin. The start date is on or before the release date. Returns the release, the same as list_releases gives it.',
			inputSchema: {
				project: ProjectKey,
				name: NewReleaseName,
				description: ReleaseDescription.optional(),
				startDate: Day.optional(),
				releaseDate: Day.optional(),
			},
		},
		({ project, name, description, startDate, releaseDate }) =>
			respond(async () =>
				releaseView(
					await api.releases.create({
						projectId: project,
						name,
						description,
						startDate,
						releaseDate,
					}),
				),
			),
	);

	server.registerTool(
		"update_release",
		{
			description:
				"Change a project's release. Needs project admin. Only the fields you pass change, and null clears a date. Status released marks it released: its release date becomes the one you pass, or stays what it was, or becomes today (UTC) when it had none, and webhooks hear about it. Returns the release, the same as list_releases gives it.",
			inputSchema: {
				project: ProjectKey,
				release: ReleaseName,
				name: NewReleaseName.optional(),
				description: ReleaseDescription.optional(),
				startDate: Day.nullable()
					.optional()
					.describe("A day as YYYY-MM-DD, or null to clear it"),
				releaseDate: Day.nullable()
					.optional()
					.describe("A day as YYYY-MM-DD, or null to clear it"),
				status: z
					.enum(DEFAULTS.RELEASE_STATUSES)
					.optional()
					.describe(
						"unreleased, released or archived. Archived releases stay on their work items but leave the pickers.",
					),
			},
		},
		({
			project,
			release: releaseName,
			name,
			description,
			startDate,
			releaseDate,
			status,
		}) =>
			respond(async () => {
				const releases = await api.releases.find({ projectId: project });
				const release = releaseNamed(releases, releaseName, project);
				const releasing = status === "released";
				let updated = await api.releases.update({
					id: release.id,
					name,
					description,
					startDate,
					releaseDate,
					status: releasing ? undefined : status,
				});
				if (releasing) {
					updated = await api.releases.markReleased({ id: release.id });
				}
				return releaseView(updated);
			}),
	);

	server.registerTool(
		"create_label",
		{
			description:
				"Add a label to a project, for work items to take by name. Needs project admin. Returns the label, the same as list_labels gives it.",
			inputSchema: {
				project: ProjectKey,
				name: z.string().describe("Up to 32 characters, unique in the project"),
				color: z.string().describe('A hex colour, like "#3b82f6"'),
			},
		},
		({ project, name, color }) =>
			respond(async () =>
				labelView(await api.labels.create({ projectId: project, name, color })),
			),
	);
}

type Notification = Awaited<
	ReturnType<Api["notifications"]["find"]>
>["notifications"][number];
type Activity = Awaited<ReturnType<Api["activity"]["findForIssue"]>>[number];
type Comment = Awaited<ReturnType<Api["comments"]["find"]>>["items"][number];

const WorkspaceId = z
	.string()
	.describe("A workspace's id, as list_workspaces gives it");
const PageLimit = z
	.number()
	.int()
	.min(1)
	.max(100)
	.optional()
	.describe("Entries per page, 1 to 100. Defaults to 50.");
const PageOffset = z
	.number()
	.int()
	.min(0)
	.optional()
	.describe("How many entries to skip. Defaults to 0.");

function page<T>(entries: T[], offset: number, limit: number) {
	const end = offset + limit;
	return {
		total: entries.length,
		nextOffset: end < entries.length ? end : null,
		entries: entries.slice(offset, end),
	};
}

function registerInboxAndActivityTools(
	server: McpServer,
	api: Api,
	itemUrl: (workspaceId: string, key: string) => string,
) {
	const workspacesFor = async (workspace: string | undefined) =>
		workspace !== undefined
			? [workspace]
			: (await api.workspaces.find()).map((w) => w.id);

	async function inbox(workspaceId: string) {
		const notifications: Notification[] = [];
		let before: { createdAt: number; id: string } | undefined;
		do {
			const result = await api.notifications.find({ workspaceId, before });
			notifications.push(...result.notifications);
			before = result.next ?? undefined;
		} while (before);
		return notifications;
	}

	const unreadCount = async (workspaces: string[]) =>
		(
			await Promise.all(
				workspaces.map((workspaceId) =>
					api.notifications.countUnread({ workspaceId }),
				),
			)
		).reduce((sum, { count }) => sum + count, 0);

	const notificationView = (notification: Notification) => ({
		id: notification.id,
		type: notification.type,
		read: notification.readAt !== null,
		key: notification.issueId,
		title: notification.title,
		actor: notification.actorName,
		workspace: notification.workspaceId,
		createdAt: date(notification.createdAt),
		url: notification.issueId
			? itemUrl(notification.workspaceId, notification.issueId)
			: `${appUrl}/${notification.workspaceId}/projects/${notification.projectId}#triage`,
	});

	server.registerTool(
		"list_notifications",
		{
			annotations: { readOnlyHint: true },
			description:
				'Your inbox: the notifications of the person this token signs in as, about work items they can still read. The type says why they were told: "assigned" (the item was assigned to them), "mention" (a comment or the item description mentioned them), "reply" (someone replied to their comment), "comment" (a comment on an item they watch), "status_changed" (an item they watch changed state), "due_soon" (an item assigned to them is due today or tomorrow), "automation" (a project automation rule named them, shown as "Automation: <rule name>") or "intake_report" (a report waits in the triage queue of a project they can triage; key is null, title is the newest report\'s, and url opens the queue). Unread first, then read, newest first within each. Opening an item in smelp marks its notifications read, and mark_notification_read does it for you. Total counts all the notifications, unread counts the unread ones, and nextOffset is the offset of the next page, or null on the last one.',
			inputSchema: {
				workspace: WorkspaceId.optional().describe(
					"A workspace's id, as list_workspaces gives it. Leave out for every workspace you belong to.",
				),
				limit: PageLimit,
				offset: PageOffset,
			},
		},
		({ workspace, limit = 50, offset = 0 }) =>
			respond(async () => {
				const notifications = (
					await Promise.all((await workspacesFor(workspace)).map(inbox))
				).flat();
				const newestFirst = (a: Notification, b: Notification) =>
					b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1);
				const unread = notifications
					.filter((n) => n.readAt === null)
					.sort(newestFirst);
				const read = notifications
					.filter((n) => n.readAt !== null)
					.sort(newestFirst);
				const { total, nextOffset, entries } = page(
					[...unread, ...read],
					offset,
					limit,
				);
				return {
					total,
					unread: unread.length,
					nextOffset,
					notifications: entries.map(notificationView),
				};
			}),
	);

	server.registerTool(
		"mark_notification_read",
		{
			description:
				"Mark notifications in your inbox (the person this token signs in as) read: one by its id from list_notifications, or all of them with all set to true. Returns how many unread notifications are left in your workspaces, or in the workspace you passed.",
			inputSchema: {
				id: z
					.string()
					.optional()
					.describe("A notification's id from list_notifications"),
				all: z
					.literal(true)
					.optional()
					.describe(
						"true marks every notification read. Pass id or all, not both.",
					),
				workspace: WorkspaceId.optional().describe(
					"With all, marks only this workspace's notifications read. A workspace's id, as list_workspaces gives it.",
				),
			},
		},
		({ id, all, workspace }) =>
			respond(async () => {
				if ((id === undefined) === (all === undefined)) {
					throw invalid("Pass id or all, not both");
				}
				const workspaces = await workspacesFor(workspace);
				if (id !== undefined) {
					await api.notifications.markRead({ id });
				} else {
					await Promise.all(
						workspaces.map((workspaceId) =>
							api.notifications.markAllRead({ workspaceId }),
						),
					);
				}
				return { unread: await unreadCount(workspaces) };
			}),
	);

	server.registerTool(
		"list_activity",
		{
			annotations: { readOnlyHint: true },
			description:
				'A work item\'s history, newest first: its comments and every change to it, like a state change, an assignment or a field edit. A comment has its id, author and Markdown body, and replyTo is the id of the earlier comment it answers, or null. A change has who made it, what it was (like "status_changed", "assigned", "updated", "label_added" or "relation_added"), the field it touched, and the values before and after where there are any, with states and assignees by name. A change or comment a project\'s automation rule made names "Automation: <rule name>" as who made it. Total counts all the entries, and nextOffset is the offset of the next page, or null on the last one.',
			inputSchema: { key: Key, limit: PageLimit, offset: PageOffset },
		},
		({ key, limit = 50, offset = 0 }) =>
			respond(async () => {
				const issue = await api.issue.find({ issueId: key });
				const [activity, comments, states, members] = await Promise.all([
					api.activity.findForIssue({ issueId: issue.id }),
					allPages(api.comments.find, { issueId: issue.id }),
					api.states.find({ projectId: issue.projectId }),
					api.projectMembers.find({ projectId: issue.projectId }),
				]);
				const stateName = (id: string | null, logged: string | null) =>
					id === null
						? null
						: (states.find((state) => state.id === id)?.name ??
							logged ??
							"a deleted state");
				const values = (entry: Activity) => {
					if (entry.action === "status_changed") {
						return {
							from: stateName(entry.oldValue, entry.oldName),
							to: stateName(entry.newValue, entry.newName),
						};
					}
					if (entry.action === "assigned") {
						return {
							from: memberName(members, entry.oldValue),
							to: memberName(members, entry.newValue),
						};
					}
					return { from: entry.oldValue, to: entry.newValue };
				};
				const changeView = (entry: Activity) => ({
					kind: "change" as const,
					by: entry.actorName,
					createdAt: entry.createdAt,
					change: entry.action.replace(/^issue\./, ""),
					field: entry.field,
					...values(entry),
					...(entry.relatedId ? { related: entry.relatedId } : {}),
				});
				const commentView = (comment: Comment) => ({
					kind: "comment" as const,
					id: comment.id,
					replyTo: comment.replyToId,
					by: comment.authorName,
					createdAt: comment.createdAt,
					body: comment.body,
				});
				const entries = [
					...activity.map(changeView),
					...comments.map(commentView),
				]
					.sort((a, b) => a.createdAt - b.createdAt)
					.reverse();
				const {
					total,
					nextOffset,
					entries: shown,
				} = page(entries, offset, limit);
				return {
					key: issue.id,
					total,
					nextOffset,
					entries: shown.map((entry) => ({
						...entry,
						createdAt: date(entry.createdAt),
					})),
				};
			}),
	);
}

type Attachment = Awaited<ReturnType<Api["attachments"]["find"]>>[number];

// Big enough for a long log or a screenshot, small enough not to flood an agent's context.
const MAX_TEXT_BYTES = 100 * 1024;
const MAX_IMAGE_BYTES = 1024 * 1024;
// Only image types the upload checked against the file's bytes.
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

const AttachmentId = z
	.string()
	.describe("An attachment's id from list_attachments");

// Any file that decodes as UTF-8 without NUL bytes reads as text, since a
// browser often uploads a .log or .txt without a content type.
function textOf(bytes: Uint8Array) {
	try {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		return text.includes("\u0000") ? null : text;
	} catch {
		return null;
	}
}

function registerAttachmentTools(
	server: McpServer,
	api: Api,
	appUrl: string,
	headers: Headers,
) {
	const attachmentView = (attachment: Attachment) => ({
		id: attachment.id,
		name: attachment.name,
		size: attachment.size,
		contentType: attachment.contentType,
		uploader: attachment.uploaderName,
		createdAt: date(attachment.createdAt),
		onComment: attachment.commentId !== null,
		downloadUrl: `${appUrl}/api/attachments/${attachment.id}`,
	});

	const attachmentsOf = async (key: string) => {
		const issue = await api.issue.find({ issueId: key });
		return api.attachments.find({ issueId: issue.id });
	};

	server.registerTool(
		"list_attachments",
		{
			annotations: { readOnlyHint: true },
			description:
				"A work item's attachments, including those on its comments, oldest first. Size is in bytes. read_attachment returns one's content. downloadUrl fetches the file with the same Authorization header.",
			inputSchema: { key: Key },
		},
		({ key }) =>
			respond(async () => (await attachmentsOf(key)).map(attachmentView)),
	);

	server.registerTool(
		"read_attachment",
		{
			annotations: { readOnlyHint: true },
			description: `Read an attachment of a work item. The first content block is its details, as list_attachments gives them. A text file up to ${MAX_TEXT_BYTES / 1024} KB follows as text, and a PNG, JPEG or WebP image up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB as an image. Anything else, or anything larger, comes with its details only, and contentOmitted says why. Fetch it from downloadUrl instead.`,
			inputSchema: { key: Key, id: AttachmentId },
		},
		async ({ key, id }): Promise<CallToolResult> => {
			try {
				const attachment = (await attachmentsOf(key)).find(
					(candidate) => candidate.id === id,
				);
				if (!attachment) {
					throw new ORPCError("NOT_FOUND", {
						message: `${key} has no attachment ${id}`,
					});
				}
				const details = attachmentView(attachment);
				const omitted = (reason: string): CallToolResult => ({
					content: [
						{
							type: "text",
							text: JSON.stringify({ ...details, contentOmitted: reason }),
						},
					],
				});

				const image = IMAGE_TYPES.has(attachment.contentType);
				const cap = image ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES;
				if (attachment.size > cap) {
					return omitted(
						`Larger than the ${image ? `${cap / 1024 / 1024} MB` : `${cap / 1024} KB`} that can be read here`,
					);
				}

				// The same check and file as a download in the web app.
				const response = await attachmentResponse(headers, attachment.id);
				if (!response.ok) {
					throw new ORPCError("NOT_FOUND", { message: await response.text() });
				}
				const bytes = new Uint8Array(await response.arrayBuffer());
				const text = JSON.stringify(details);
				if (image) {
					return {
						content: [
							{ type: "text", text },
							{
								type: "image",
								data: Buffer.from(bytes).toString("base64"),
								mimeType: attachment.contentType,
							},
						],
					};
				}
				const body = textOf(bytes);
				if (body === null) return omitted("Not a text file or an image");
				return {
					content: [
						{ type: "text", text },
						{ type: "text", text: body },
					],
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: errorText(error) }],
					isError: true,
				};
			}
		},
	);
}
