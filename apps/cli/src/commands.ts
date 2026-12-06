import { parseArgs } from "node:util";
import { issueBranchName } from "@smelp/web/lib/issue-branch";
import { version } from "../../../package.json";
import type { Api } from "./api";
import { type Config, normalizeUrl } from "./config";
import type { OAuthTokens } from "./oauth";

export class CliError extends Error {}

export type GitResult = { ok: boolean; output: string };

export type Deps = {
	config: Partial<Config>;
	api: (config: Config) => Api;
	saveConfig: (config: Config) => Promise<string>;
	removeConfig: () => Promise<void>;
	readToken: () => Promise<string>;
	/** Whether stdin is a terminal, so a person can sign in through the browser. */
	interactive: boolean;
	browserLogin: (url: string) => Promise<OAuthTokens>;
	git: (args: string[]) => GitResult;
	openUrl: (url: string) => void;
	out: (text: string) => void;
};

export const USAGE = `smelp: work smelp items from the terminal

Usage:
  smelp login --url <url>       Sign in through your browser
  smelp login --url <url> --token
                                Sign in with an API token instead (prompted, or read from stdin)
  smelp logout                  Forget the saved login
  smelp ls [PROJECT] [--all]    Your open items, or a project's (--all adds done and cancelled)
  smelp ls PROJECT --release <name>
                                Only the project's items with that fix release
  smelp new PROJECT <title> [--description <text>] [--type task|bug|story|epic]
            [--field Name=value]...
                                --field sets a custom field; repeat it for more.
                                A multi select takes names separated by commas.
  smelp show KEY                An item's details, releases, custom fields and description
  smelp start KEY               Create or switch to the item's git branch and move it to In Progress
  smelp open KEY                Open the item in your browser
  smelp --version               Print the CLI's version

A piped token is read from stdin without --token. Create API tokens on your
account page in smelp. SMELP_URL and SMELP_TOKEN override the saved login.`;

const ISSUE_TYPES = ["task", "bug", "story", "epic"] as const;
type IssueType = (typeof ISSUE_TYPES)[number];

type Page<Item, Cursor> = { items: Item[]; next: Cursor | null };

async function allPages<Input extends object, Item, Cursor>(
	fetchPage: (input: Input & { after?: Cursor }) => Promise<Page<Item, Cursor>>,
	input: Input,
) {
	const items: Item[] = [];
	let after: Cursor | undefined;
	do {
		const page = await fetchPage({ ...input, after });
		items.push(...page.items);
		after = page.next ?? undefined;
	} while (after);
	return items;
}

function table(rows: string[][]) {
	const widths = rows.reduce<number[]>(
		(acc, row) => row.map((cell, i) => Math.max(acc[i] ?? 0, cell.length)),
		[],
	);
	return rows
		.map((row) =>
			row
				.map((cell, i) =>
					i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0),
				)
				.join("  "),
		)
		.join("\n");
}

const itemKey = (key: string | undefined) => {
	if (!key || !/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key)) {
		throw new CliError(
			`Expected a work item key like ABC-12, got "${key ?? ""}"`,
		);
	}
	return key.toUpperCase();
};

export async function run(argv: string[], deps: Deps) {
	const [command, ...rest] = argv;
	const { values, positionals } = parseArgs({
		args: rest,
		allowPositionals: true,
		options: {
			url: { type: "string" },
			all: { type: "boolean" },
			description: { type: "string", short: "d" },
			type: { type: "string", short: "t" },
			field: { type: "string", short: "f", multiple: true },
			release: { type: "string", short: "r" },
			token: { type: "boolean" },
			help: { type: "boolean", short: "h" },
			version: { type: "boolean", short: "v" },
		},
	});

	if (command === "--version" || command === "-v" || values.version) {
		deps.out(`smelp ${version}`);
		return;
	}

	if (!command || command === "help" || values.help || command === "--help") {
		deps.out(USAGE);
		return;
	}

	if (command === "login") return login(deps, values.url, values.token);
	if (command === "logout") {
		await deps.removeConfig();
		deps.out("Signed out. The token still works until you revoke it in smelp.");
		return;
	}

	const commands: Record<string, (ctx: Context) => Promise<void>> = {
		ls: (ctx) => list(ctx, positionals[0], values.all ?? false, values.release),
		new: (ctx) =>
			create(ctx, positionals[0], positionals.slice(1).join(" "), {
				description: values.description,
				type: values.type,
				fields: values.field ?? [],
			}),
		show: (ctx) => show(ctx, itemKey(positionals[0])),
		start: (ctx) => start(ctx, itemKey(positionals[0])),
		open: (ctx) => open(ctx, itemKey(positionals[0])),
	};
	const handler = commands[command];
	if (!handler) throw new CliError(`Unknown command "${command}"\n\n${USAGE}`);

	const { url, token } = deps.config;
	if (!url || !token) {
		throw new CliError(
			"Not signed in. Run `smelp login --url <your smelp>` or set SMELP_URL and SMELP_TOKEN.",
		);
	}
	await handler({ api: deps.api({ ...deps.config, url, token }), url, deps });
}

type Context = { api: Api; url: string; deps: Deps };

async function login(
	deps: Deps,
	urlOption: string | undefined,
	useToken: boolean | undefined,
) {
	const rawUrl = urlOption ?? deps.config.url;
	if (!rawUrl)
		throw new CliError("Pass the smelp address: smelp login --url <url>");
	const url = normalizeUrl(rawUrl);
	const config: Config =
		useToken || !deps.interactive
			? { url, token: await apiToken(deps) }
			: { url, ...(await deps.browserLogin(url)) };
	const { user } = await deps.api(config).auth.me();
	const file = await deps.saveConfig(config);
	deps.out(`Signed in to ${url} as ${user.displayName}. Saved to ${file}.`);
}

async function apiToken(deps: Deps) {
	const token = (await deps.readToken()).trim();
	if (!token.startsWith("smelp_")) {
		throw new CliError(
			"That isn't a smelp API token. Create one on your account page; it starts with smelp_.",
		);
	}
	return token;
}

const itemUrl = (url: string, workspaceId: string, key: string) =>
	`${url}/${workspaceId}/browse/${key}`;

async function list(
	ctx: Context,
	project: string | undefined,
	all: boolean,
	releaseName: string | undefined,
) {
	const { api, deps } = ctx;
	if (!project && releaseName !== undefined) {
		throw new CliError(
			"--release needs a project: smelp ls PROJECT --release <name>",
		);
	}
	if (!project) {
		const workspaces = await api.workspaces.find();
		const lists = await Promise.all(
			workspaces.map(({ id }) =>
				allPages(api.issues.findMine, { workspaceId: id }),
			),
		);
		const items = lists.flat().sort((a, b) => b.updatedAt - a.updatedAt);
		deps.out(
			items.length === 0
				? "Nothing is assigned to you."
				: table(
						items.map((item) => [item.id, item.stateName ?? "", item.title]),
					),
		);
		return;
	}

	const projectId = project.toUpperCase();
	const [states, items, releases] = await Promise.all([
		api.states.find({ projectId }),
		allPages(api.issues.find, { projectId }),
		releaseName === undefined ? [] : api.releases.find({ projectId }),
	]);
	const release =
		releaseName === undefined
			? undefined
			: releaseNamed(releases, releaseName, projectId);
	const stateById = new Map(states.map((state) => [state.id, state]));
	const shown = items.filter((item) => {
		const group = stateById.get(item.state)?.group;
		return (
			(all || (group !== "completed" && group !== "cancelled")) &&
			(!release || item.fixReleaseIds.includes(release.id))
		);
	});
	const what = `${all ? "" : "open "}work items${release ? ` with the fix release ${release.name}` : ""}`;
	deps.out(
		shown.length === 0
			? `${projectId} has no ${what}.`
			: table(
					shown.map((item) => [
						item.id,
						stateById.get(item.state)?.name ?? "",
						item.title,
					]),
				),
	);
}

type Field = Awaited<ReturnType<Api["customFields"]["find"]>>[number];
type Release = Awaited<ReturnType<Api["releases"]["find"]>>[number];
type Member = Awaited<ReturnType<Api["projectMembers"]["find"]>>[number];
type FieldValue = string | number | boolean | string[];

const same = (a: string, b: string) =>
	a.trim().toLowerCase() === b.trim().toLowerCase();

function releaseNamed(releases: Release[], name: string, project: string) {
	const release = releases.find((candidate) => same(candidate.name, name));
	if (release) return release;
	throw new CliError(
		releases.length === 0
			? `${project} has no releases.`
			: `No release "${name.trim()}" in ${project}. Releases: ${releases.map((r) => r.name).join(", ")}`,
	);
}

function optionId(field: Field, name: string) {
	const option = field.options.find((candidate) => same(candidate.name, name));
	if (option) return option.id;
	throw new CliError(
		`${field.name} has no option "${name}". Options: ${field.options.map((o) => o.name).join(", ")}`,
	);
}

// A --field value is always text, read by the field's type.
function fieldValue(field: Field, text: string, members: Member[]): FieldValue {
	switch (field.type) {
		case "number": {
			const number = Number(text);
			if (text.trim() === "" || !Number.isFinite(number)) {
				throw new CliError(`${field.name} takes a number, got "${text}"`);
			}
			return number;
		}
		case "checkbox": {
			const word = text.trim().toLowerCase();
			if (["yes", "true", "1"].includes(word)) return true;
			if (["no", "false", "0"].includes(word)) return false;
			throw new CliError(`${field.name} takes yes or no, got "${text}"`);
		}
		case "select":
			return optionId(field, text);
		case "multi_select":
			return text
				.split(",")
				.filter((name) => name.trim() !== "")
				.map((name) => optionId(field, name));
		case "person": {
			const matches = members.filter((member) =>
				[member.displayName, member.fullName, member.email].some(
					(value) => value !== undefined && same(value, text),
				),
			);
			if (matches.length === 1) return (matches[0] as Member).userId;
			throw new CliError(
				matches.length === 0
					? `No member "${text}" for ${field.name}. Members: ${members.map((m) => m.displayName).join(", ")}`
					: `More than one member matches "${text}". Use their email instead.`,
			);
		}
		default:
			return text;
	}
}

function fieldValues(flags: string[], fields: Field[], members: Member[]) {
	const values: Record<string, FieldValue> = {};
	for (const flag of flags) {
		const at = flag.indexOf("=");
		if (at <= 0) {
			throw new CliError(`--field takes Name=value, got "${flag}"`);
		}
		const name = flag.slice(0, at);
		const field = fields.find((candidate) => same(candidate.name, name));
		if (!field) {
			throw new CliError(
				fields.length === 0
					? "This project has no custom fields."
					: `No field "${name.trim()}". Fields: ${fields.map((f) => f.name).join(", ")}`,
			);
		}
		values[field.id] = fieldValue(field, flag.slice(at + 1), members);
	}
	return values;
}

function fieldText(field: Field, value: FieldValue, members: Member[]) {
	const optionName = (id: string) =>
		field.options.find((option) => option.id === id)?.name ??
		"a removed option";
	switch (field.type) {
		case "select":
			return optionName(value as string);
		case "multi_select":
			return (value as string[]).map(optionName).join(", ");
		case "person":
			return (
				members.find((member) => member.userId === value)?.displayName ??
				"a former member"
			);
		case "checkbox":
			return value ? "Yes" : "No";
		default:
			return String(value);
	}
}

async function create(
	ctx: Context,
	project: string | undefined,
	title: string,
	options: { description?: string; type?: string; fields: string[] },
) {
	const { api, url, deps } = ctx;
	if (!project || !title.trim()) {
		throw new CliError('Usage: smelp new PROJECT "title of the item"');
	}
	const type = options.type?.toLowerCase();
	if (type !== undefined && !ISSUE_TYPES.includes(type as IssueType)) {
		throw new CliError(`--type must be one of ${ISSUE_TYPES.join(", ")}`);
	}
	const projectId = project.toUpperCase();
	const [found, states] = await Promise.all([
		api.project.find({ projectId }),
		api.states.find({ projectId }),
	]);
	const initial = states.find((state) => state.isDefault) ?? states[0];
	if (!initial) throw new CliError(`${projectId} has no states`);
	let customFields: Record<string, FieldValue> | undefined;
	if (options.fields.length > 0) {
		const [fields, members] = await Promise.all([
			api.customFields.find({ projectId }),
			api.projectMembers.find({ projectId }),
		]);
		customFields = fieldValues(options.fields, fields, members);
	}
	const created = await api.issue.create({
		projectId: found.id,
		workspaceId: found.workspaceId,
		title: title.trim(),
		description: options.description ?? "",
		state: initial.id,
		type: type as IssueType | undefined,
		customFields,
	});
	deps.out(
		`Created ${created.id} in ${initial.name}\n${itemUrl(url, found.workspaceId, created.id)}`,
	);
}

async function show(ctx: Context, key: string) {
	const { api, url, deps } = ctx;
	const issue = await api.issue.find({ issueId: key });
	const hasReleases =
		issue.fixReleaseIds.length > 0 || issue.affectsReleaseIds.length > 0;
	const [states, members, fields, releases] = await Promise.all([
		api.states.find({ projectId: issue.projectId }),
		api.projectMembers.find({ projectId: issue.projectId }),
		api.customFields.find({ projectId: issue.projectId }),
		hasReleases ? api.releases.find({ projectId: issue.projectId }) : [],
	]);
	const releaseNames = (ids: string[]) =>
		ids
			.map(
				(id) =>
					releases.find((release) => release.id === id)?.name ??
					"a removed release",
			)
			.join(", ");
	const releaseRows: string[][] = [];
	if (issue.fixReleaseIds.length > 0) {
		releaseRows.push(["Fix release:", releaseNames(issue.fixReleaseIds)]);
	}
	if (issue.affectsReleaseIds.length > 0) {
		releaseRows.push([
			"Affects release:",
			releaseNames(issue.affectsReleaseIds),
		]);
	}
	const state = states.find((candidate) => candidate.id === issue.state);
	const assignee = members.find((member) => member.userId === issue.assignee);
	const facts = [
		issue.type,
		state?.name,
		issue.priority !== "none" ? `${issue.priority} priority` : undefined,
		issue.assignee
			? `assigned to ${assignee?.displayName ?? "a former member"}`
			: "unassigned",
		issue.parentId ? `part of ${issue.parentId}` : undefined,
	].filter(Boolean);
	const setFields = fields.flatMap((field) => {
		const value = issue.customFields[field.id];
		return value === undefined
			? []
			: [[`${field.name}:`, fieldText(field, value, members)]];
	});
	deps.out(
		[
			`${issue.id}  ${issue.title}`,
			facts.join(" · "),
			itemUrl(url, issue.workspaceId, issue.id),
			...(releaseRows.length + setFields.length > 0
				? ["", table([...releaseRows, ...setFields])]
				: []),
			...(issue.description.trim() ? ["", issue.description.trim()] : []),
		].join("\n"),
	);
}

async function start(ctx: Context, key: string) {
	const { api, deps } = ctx;
	const inRepo = deps.git(["rev-parse", "--is-inside-work-tree"]);
	if (!inRepo.ok)
		throw new CliError("Run smelp start inside a git repository.");

	const issue = await api.issue.find({ issueId: key });
	const states = await api.states.find({ projectId: issue.projectId });
	const started =
		states.find((state) => state.name.trim().toLowerCase() === "in progress") ??
		states.find((state) => state.group === "started");
	if (!started) {
		throw new CliError(
			`${issue.projectId} has no started state to move ${key} to.`,
		);
	}

	const branch = issueBranchName(issue.id, issue.title);
	const exists = deps.git([
		"rev-parse",
		"--verify",
		"--quiet",
		`refs/heads/${branch}`,
	]).ok;
	const switched = deps.git(
		exists ? ["switch", branch] : ["switch", "-c", branch],
	);
	if (!switched.ok) {
		throw new CliError(
			`git couldn't switch to ${branch}:\n${switched.output.trim()}`,
		);
	}
	deps.out(
		`${exists ? "Switched to" : "Created and switched to"} branch ${branch}`,
	);

	if (issue.state === started.id) {
		deps.out(`${issue.id} is already ${started.name}`);
		return;
	}
	await api.issue.update({ id: issue.id, state: started.id });
	deps.out(`Moved ${issue.id} to ${started.name}`);
}

async function open(ctx: Context, key: string) {
	const { api, url, deps } = ctx;
	const issue = await api.issue.find({ issueId: key });
	const link = itemUrl(url, issue.workspaceId, issue.id);
	deps.openUrl(link);
	deps.out(link);
}
