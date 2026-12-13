import {
	type CustomFieldOption,
	type CustomFieldValue,
	DEFAULTS,
	type DefaultIssueTypeName,
	type IssuePriority,
	type StateGroup,
	type tables,
} from "@smelp/db";
import { generateNKeysBetween } from "fractional-indexing";
import * as v from "valibot";
import {
	MAX_FIELDS_PER_PROJECT,
	MAX_OPTIONS_PER_FIELD,
} from "./custom-field-define";
import { Day, daySpan, MAX_CYCLE_DAYS } from "./day";
import {
	convertValues,
	type ImportFieldChoice,
	type ImportFieldType,
	suggestFieldType,
} from "./import-custom-fields";
import { defaultIssueTypes } from "./issue-type";
import { PROJECT_KEY_PATTERN as ID_PATTERN } from "./project-key";

// Turns another tracker's data plus the importer's choices into (a) the dry run shown
// before anything is saved and (b) the exact rows the import writes. Both come from
// this one function, so what the dry run promises is what gets created. Pure: callers
// hand in what they read from the database.
//
// Every importer (Jira CSV, GitHub Issues, ...) reads its source into ImportData and
// describes itself with a SourceProfile. Everything after that is shared.

export type ImportComment = {
	createdAt: number | null;
	/** The author as the source names them: a user key or a name. */
	author: string;
	body: string;
};

export type ImportLink = {
	/** The link type's name, e.g. "Blocks" or "Relates". */
	type: string;
	direction: "outward" | "inward";
	/** The other item's key. */
	key: string;
};

export type ImportIssue = {
	/** Unique within the import, e.g. "ABC-12" or "owner/repo#12". */
	key: string;
	/** Becomes the smelp item's number, so it must be unique within its project. */
	number: number;
	projectKey: string;
	id: string | null;
	summary: string;
	/** The source's own type and priority names, read by the profile. */
	type: string;
	status: string;
	statusCategory: string | null;
	priority: string | null;
	description: string;
	createdAt: number | null;
	updatedAt: number | null;
	/** YYYY-MM-DD. */
	dueDate: string | null;
	/** Story points. */
	estimate: number | null;
	assignee: string | null;
	assigneeId: string | null;
	reporter: string | null;
	reporterId: string | null;
	labels: string[];
	/** Every sprint the item was in, in order. It ends up in the last. */
	sprints: string[];
	/** A milestone or similar grouping, which becomes a module. */
	milestone?: string | null;
	/** Versions that ship the item, which become its fix releases. */
	fixVersions?: string[];
	/** Versions a bug was found in, which become its affected releases. */
	affectsVersions?: string[];
	/** The item's page in the source, added as a link on the imported item. */
	url?: string | null;
	parentId: string | null;
	parentKey: string | null;
	comments: ImportComment[];
	links: ImportLink[];
	/** Raw custom field values by column name. A column the source repeats has several. */
	customFields?: Record<string, string[]>;
};

export type ImportProject = {
	key: string;
	name: string;
	description: string;
	/** What to base a suggested project id on, when not the key. */
	idHint?: string;
};

export type ImportData<I extends ImportIssue = ImportIssue> = {
	projects: ImportProject[];
	issues: I[];
	/** User key -> display name. */
	userNames: Map<string, string>;
	/** User key -> email address, when the source tells. Used to match people. */
	userEmails?: Map<string, string>;
	/** User key -> another name to match people by, like a profile's full name. */
	userAltNames?: Map<string, string>;
	/** Lowercased label name -> its color as #rrggbb, when the source has colors. */
	labelColors?: Map<string, string>;
	/** Milestone name -> what the module made from it carries. */
	milestones?: Map<string, { description: string; targetDate: string | null }>;
	/** Custom field columns with a value, in source order. */
	customFieldColumns?: { name: string; repeated: boolean }[];
	warnings: string[];
};

/** What differs between importers once their data is read. */
export type SourceProfile<I extends ImportIssue = ImportIssue> = {
	/** Stored in import_record.source and on the project.created event. */
	source: string;
	/** The tracker's name, as messages and footers show it. */
	name: string;
	/** One of the default types, which every imported project starts with. */
	typeOf: (issue: I) => DefaultIssueTypeName;
	priorityOf: (issue: I) => IssuePriority;
	/** Rewrites source-specific markup, like mentions, in descriptions and comments. */
	rewrite: (text: string, userNames: ReadonlyMap<string, string>) => string;
	/** Extra lines for an item's footer, after its status. */
	footerLines: (issue: I) => string[];
	/**
	 * Why the source says the item was closed, like "Won't Do". A closed item
	 * gets the resolution of that name, made when the project lacks it.
	 */
	resolutionOf?: (issue: I) => string | null;
};

export const STATE_TARGETS = [
	"backlog",
	"todo",
	"in_progress",
	"done",
	"cancelled",
] as const;
export type StateTarget = (typeof STATE_TARGETS)[number];

// The states every imported project gets (the same four a new project starts with),
// plus "Cancelled" when something maps to it.
const STATES: Record<
	StateTarget,
	{ name: string; group: StateGroup; position: number }
> = {
	backlog: { name: "Backlog", group: "backlog", position: 0 },
	todo: { name: "Todo", group: "unstarted", position: 1 },
	in_progress: { name: "In Progress", group: "started", position: 2 },
	done: { name: "Done", group: "completed", position: 3 },
	cancelled: { name: "Cancelled", group: "cancelled", position: 4 },
};

export type ProjectChoice = {
	include?: boolean;
	id?: string;
	name?: string;
	access?: "public" | "private";
};

export type Mapping = {
	projects?: Record<string, ProjectChoice>;
	statuses?: Record<string, StateTarget>;
	/** Source user key -> smelp user id, or null to leave them unmatched. */
	users?: Record<string, string | null>;
	/** Sprint name -> its dates. A sprint left out is not imported. */
	sprints?: Record<string, { startDate: string; endDate: string }>;
	/** Custom field column name -> the type to import it as, or "skip". */
	customFields?: Record<string, ImportFieldChoice>;
};

export type Candidate = {
	id: string;
	displayName: string;
	fullName: string;
	email: string;
};

export type PlanContext = {
	importerId: string;
	workspaceId: string;
	/** Every auth_space id: a project's id is its space's id. */
	takenIds: ReadonlySet<string>;
	/** Source keys of this workspace's projects imported from this source before. */
	importedKeys: ReadonlySet<string>;
	/** Workspace members who may be given work: members and admins, not guests. */
	candidates: readonly Candidate[];
	now: number;
};

export type IdProblem = "invalid" | "taken" | "imported" | "duplicate";

export type DryRunProject = {
	sourceKey: string;
	sourceName: string;
	include: boolean;
	id: string;
	name: string;
	access: "public" | "private";
	idProblem: IdProblem | null;
	/** Imported into this workspace before, so it's left out by default. */
	alreadyImported: boolean;
	states: string[];
	workItems: number;
	subItems: number;
	comments: number;
	relations: number;
	webLinks: number;
	labels: number;
	members: number;
	cycles: number;
	modules: number;
	releases: number;
	customFields: number;
};

export type DryRun = {
	projects: DryRunProject[];
	statuses: {
		name: string;
		category: string | null;
		count: number;
		target: StateTarget;
	}[];
	users: {
		key: string;
		name: string;
		assigned: number;
		comments: number;
		userId: string | null;
		matchedBy: "email" | "name" | "chosen" | null;
	}[];
	/** Sprints that hold items, in the order the file first names them. */
	sprints: {
		name: string;
		items: number;
		startDate: string | null;
		endDate: string | null;
	}[];
	/**
	 * Releases the import creates from versions, ignoring case, in the order the
	 * file first names them. Each project that uses one gets its own.
	 */
	releases: { name: string; items: number }[];
	/** Custom field columns that have a value in the included projects. */
	customFields: {
		name: string;
		/** Items with a value. */
		items: number;
		/** Different values, ignoring case. */
		distinct: number;
		repeated: boolean;
		/** Up to 3 values, to show what the column holds. */
		samples: string[];
		suggested: ImportFieldType;
		choice: ImportFieldChoice;
		/** Values that don't fit the chosen type and are skipped. */
		skippedValues: number;
	}[];
	candidates: { id: string; displayName: string; email: string }[];
	totals: {
		projects: number;
		workItems: number;
		subItems: number;
		comments: number;
		relations: number;
		cycles: number;
		modules: number;
		releases: number;
		customFields: number;
	};
	warnings: string[];
	/** Problems that stop the import until fixed. */
	errors: string[];
};

export type ProjectWrite = {
	space: tables["auth_space"];
	members: tables["auth_space_member"][];
	project: tables["project"];
	counter: tables["project_counter"];
	states: tables["state"][];
	/** The defaults every project starts with, then any the source adds. */
	resolutions: tables["resolution"][];
	/** The types every project starts with, which items name by `type`. */
	issueTypes: tables["issue_type"][];
	cycles: tables["cycle"][];
	modules: tables["module"][];
	releases: tables["release"][];
	issueReleases: tables["issue_release"][];
	record: tables["import_record"];
	issues: tables["issue"][];
	comments: tables["comment"][];
	webLinks: tables["issue_link"][];
	labels: tables["label"][];
	issueLabels: tables["issue_label"][];
	/** Fields to create, or to reuse when the project has one of that name and type. */
	customFields: PlannedCustomField[];
	/** Values by planned field id, in the planned option ids. */
	customFieldValues: {
		issueId: string;
		values: Record<string, CustomFieldValue>;
	}[];
};

export type PlannedCustomField = {
	id: string;
	name: string;
	type: ImportFieldType;
	options: CustomFieldOption[];
};

export type Plan = {
	dryRun: DryRun;
	projects: ProjectWrite[];
	relations: tables["issue_relation"][];
};

const PROJECT_NAME_MAX = 32;
const TITLE_MAX = 120;
const DESCRIPTION_MAX = 20_000;
const COMMENT_MAX = 10_000;
const PROJECT_DESCRIPTION_MAX = 2_000;
const FOOTER_MAX = 2_000;
const LABEL_NAME_MAX = 32;
const MODULE_NAME_MAX = 80;
const MODULE_DESCRIPTION_MAX = 2_000;
const RELEASE_NAME_MAX = 80;
const RELEASES_PER_KIND_MAX = 50;
const RESOLUTION_NAME_MAX = 32;
// Labels without a color in the source, so each one gets the next of these in turn.
const LABEL_COLORS = [
	"#3b82f6",
	"#22c55e",
	"#f97316",
	"#a855f7",
	"#ef4444",
	"#14b8a6",
	"#eab308",
	"#ec4899",
];
const TRUNCATED = "\n\n[...truncated]";

const nameKey = (name: string) =>
	name.trim().replace(/\s+/g, " ").toLowerCase();
const looksLikeEmail = (value: string) =>
	/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);

// Never cuts a character in half (emoji take two UTF-16 units).
export function clip(text: string, max: number) {
	if (text.length <= max) return text;
	const code = text.charCodeAt(max - 1);
	const splitsPair = code >= 0xd800 && code <= 0xdbff;
	return text.slice(0, splitsPair ? max - 1 : max);
}

// Without a Status Category column, the status name is all there is to go on.
export function defaultTarget(
	status: string,
	category: string | null,
): StateTarget {
	const name = status.toLowerCase();
	if (
		/cancel|won'?t|wont|reject|declin|obsolete|invalid|not planned|duplicate/.test(
			name,
		)
	) {
		return "cancelled";
	}
	if (/backlog|icebox|parked|someday/.test(name)) return "backlog";
	const cat = category?.toLowerCase() ?? "";
	if (cat === "done" || cat === "complete" || cat === "completed")
		return "done";
	if (cat === "in progress" || cat === "indeterminate") return "in_progress";
	if (cat === "to do" || cat === "new") return "todo";
	if (/done|closed|resolved|complete|finished|released|shipped/.test(name)) {
		return "done";
	}
	if (
		/progress|review|test|develop|doing|blocked|qa|verify|started/.test(name)
	) {
		return "in_progress";
	}
	return "todo";
}

function suggestId(key: string, taken: (id: string) => boolean) {
	const base = key.toUpperCase().replace(/[^A-Z0-9]/g, "");
	const letters = base.replace(/^[0-9]+/, "") || "PRJ";
	const candidates = [letters.slice(0, 5)];
	for (let i = 1; i <= 99; i++) {
		const suffix = String(i);
		candidates.push(letters.slice(0, 5 - suffix.length) + suffix);
	}
	return (
		candidates.find((id) => ID_PATTERN.test(id) && !taken(id)) ??
		letters.slice(0, 5)
	);
}

export function isValidWebUrl(value: string) {
	try {
		const { protocol } = new URL(value);
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

type Resolved = { key: string; name: string };

export function buildPlan<I extends ImportIssue>(
	parsed: ImportData<I>,
	mapping: Mapping,
	ctx: PlanContext,
	profile: SourceProfile<I>,
): Plan {
	const tracker = profile.name;
	const warnings = [...parsed.warnings];
	const errors: string[] = [];
	const { issues } = parsed;

	// ---- Source users: one identity per account id or name -------------------------
	const nameToKey = new Map<string, string>();
	const names = new Map<string, string>(parsed.userNames);
	for (const [key, name] of parsed.userNames) nameToKey.set(nameKey(name), key);
	const register = (name: string | null, id: string | null) => {
		if (name && !id && !nameToKey.has(nameKey(name))) {
			nameToKey.set(nameKey(name), name);
			names.set(name, name);
		}
	};
	for (const issue of issues) {
		register(issue.assignee, issue.assigneeId);
		register(issue.reporter, issue.reporterId);
	}
	const person = (name: string | null, id: string | null): Resolved | null => {
		if (id) return { key: id, name: names.get(id) ?? name ?? id };
		if (name) return { key: nameToKey.get(nameKey(name)) ?? name, name };
		return null;
	};
	// A comment author is an account id, or a name, depending on the export.
	const author = (raw: string): Resolved | null => {
		if (!raw) return null;
		if (names.has(raw)) return { key: raw, name: names.get(raw) ?? raw };
		const byName = nameToKey.get(nameKey(raw));
		if (byName) return { key: byName, name: names.get(byName) ?? raw };
		return { key: raw, name: raw };
	};

	// ---- Projects ---------------------------------------------------------------
	// Keys that can be used as they are are kept back, so a suggestion made for an
	// unusable key never takes one of them.
	const chosenIds = new Set<string>(
		parsed.projects.flatMap((origin) => {
			const explicit = mapping.projects?.[origin.key]?.id?.trim().toUpperCase();
			if (explicit) return [explicit];
			return ID_PATTERN.test(origin.key) && !ctx.takenIds.has(origin.key)
				? [origin.key]
				: [];
		}),
	);
	const projectPlans = parsed.projects.map((origin) => {
		const choice = mapping.projects?.[origin.key] ?? {};
		const imported = ctx.importedKeys.has(origin.key);
		const include = choice.include ?? !imported;
		const suggested = suggestId(
			origin.idHint ?? origin.key,
			(id) => ctx.takenIds.has(id) || chosenIds.has(id),
		);
		const wanted = ID_PATTERN.test(origin.key) && !ctx.takenIds.has(origin.key);
		const id = (choice.id ?? (wanted ? origin.key : suggested))
			.trim()
			.toUpperCase();
		chosenIds.add(id);
		const name = clip(
			(choice.name ?? origin.name).trim() || origin.key,
			PROJECT_NAME_MAX,
		);
		return {
			origin,
			include,
			id,
			name: name.length < 2 ? `${name}${origin.key}`.slice(0, 32) : name,
			access: choice.access ?? ("private" as const),
			imported,
		};
	});

	const idCounts = new Map<string, number>();
	for (const p of projectPlans) {
		if (p.include) idCounts.set(p.id, (idCounts.get(p.id) ?? 0) + 1);
	}
	const problemOf = (p: (typeof projectPlans)[number]): IdProblem | null => {
		if (!p.include) return null;
		if (p.imported) return "imported";
		if (!ID_PATTERN.test(p.id)) return "invalid";
		if (ctx.takenIds.has(p.id)) return "taken";
		if ((idCounts.get(p.id) ?? 0) > 1) return "duplicate";
		return null;
	};
	for (const p of projectPlans) {
		if (p.include && p.name.trim().length < 2) {
			errors.push(
				`Project ${p.origin.key}: the name needs at least 2 characters.`,
			);
		}
		const problem = problemOf(p);
		if (problem === "imported") {
			errors.push(
				`${tracker} project ${p.origin.key} was already imported into this workspace. Leave it out, or delete the imported project first.`,
			);
		} else if (problem === "invalid") {
			errors.push(
				`Project ${p.origin.key}: "${p.id}" can't be used as an id. Use 2 to 5 letters or digits, starting with a letter.`,
			);
		} else if (problem === "taken") {
			errors.push(
				`Project ${p.origin.key}: the id ${p.id} is already in use. Choose another.`,
			);
		} else if (problem === "duplicate") {
			errors.push(`The id ${p.id} is chosen for more than one project.`);
		}
	}

	const included = new Map(
		projectPlans.filter((p) => p.include).map((p) => [p.origin.key, p]),
	);
	if (included.size === 0)
		errors.push("Select at least one project to import.");

	const items = issues.filter((issue) => included.has(issue.projectKey));

	// ---- Statuses ---------------------------------------------------------------
	const statusInfo = new Map<
		string,
		{ category: string | null; count: number }
	>();
	for (const issue of items) {
		const entry = statusInfo.get(issue.status) ?? {
			category: issue.statusCategory,
			count: 0,
		};
		entry.count++;
		entry.category ??= issue.statusCategory;
		statusInfo.set(issue.status, entry);
	}
	const targetOf = (status: string): StateTarget =>
		mapping.statuses?.[status] ??
		defaultTarget(status, statusInfo.get(status)?.category ?? null);

	// ---- Users ------------------------------------------------------------------
	const candidateById = new Map(ctx.candidates.map((c) => [c.id, c]));
	const byEmail = new Map(
		ctx.candidates.map((c) => [c.email.trim().toLowerCase(), c.id]),
	);
	const byName = new Map<string, string | null>();
	for (const c of ctx.candidates) {
		for (const name of new Set([c.displayName, c.fullName])) {
			const k = nameKey(name);
			if (!k) continue;
			// Two people with one name can't be told apart, so neither is matched.
			byName.set(k, byName.has(k) && byName.get(k) !== c.id ? null : c.id);
		}
	}
	const userStats = new Map<
		string,
		{ name: string; assigned: number; comments: number }
	>();
	const touch = (who: Resolved | null, field: "assigned" | "comments") => {
		if (!who) return;
		const entry = userStats.get(who.key) ?? {
			name: who.name,
			assigned: 0,
			comments: 0,
		};
		entry[field]++;
		userStats.set(who.key, entry);
	};
	for (const issue of items) {
		touch(person(issue.assignee, issue.assigneeId), "assigned");
		for (const comment of issue.comments) {
			touch(author(comment.author), "comments");
		}
		// Reporters become the creator of their items, so they can be mapped too.
		const reporter = person(issue.reporter, issue.reporterId);
		if (reporter && !userStats.has(reporter.key)) {
			userStats.set(reporter.key, {
				name: reporter.name,
				assigned: 0,
				comments: 0,
			});
		}
	}

	const matches = new Map<
		string,
		{ userId: string | null; by: "email" | "name" | "chosen" | null }
	>();
	for (const [key, info] of userStats) {
		const chosen = mapping.users?.[key];
		if (chosen !== undefined) {
			if (chosen !== null && !candidateById.has(chosen)) {
				errors.push(
					`${info.name} is mapped to someone who isn't a member of this workspace.`,
				);
				matches.set(key, { userId: null, by: null });
			} else {
				matches.set(key, {
					userId: chosen,
					by: chosen === null ? null : "chosen",
				});
			}
			continue;
		}
		const email = [key, info.name, parsed.userEmails?.get(key) ?? ""].find(
			looksLikeEmail,
		);
		const emailMatch = email ? byEmail.get(email.trim().toLowerCase()) : null;
		if (emailMatch) {
			matches.set(key, { userId: emailMatch, by: "email" });
			continue;
		}
		const altName = parsed.userAltNames?.get(key);
		const nameMatch =
			byName.get(nameKey(info.name)) ??
			(altName ? byName.get(nameKey(altName)) : undefined);
		matches.set(
			key,
			nameMatch
				? { userId: nameMatch, by: "name" }
				: { userId: null, by: null },
		);
	}
	const userIdOf = (who: Resolved | null) =>
		who ? (matches.get(who.key)?.userId ?? null) : null;

	// ---- Issues -----------------------------------------------------------------
	const issueId = (issue: I) =>
		`${included.get(issue.projectKey)?.id}-${issue.number}`;
	const byKey = new Map(items.map((issue) => [issue.key, issue]));
	const bySourceId = new Map(
		items.flatMap((issue) => (issue.id ? [[issue.id, issue] as const] : [])),
	);

	let orphanedSubTasks = 0;
	const parentOf = new Map<string, string>();
	for (const issue of items) {
		if (!issue.parentId && !issue.parentKey) continue;
		const parent =
			(issue.parentId ? bySourceId.get(issue.parentId) : undefined) ??
			(issue.parentKey ? byKey.get(issue.parentKey) : undefined);
		if (!parent || parent.projectKey !== issue.projectKey) {
			orphanedSubTasks++;
			continue;
		}
		parentOf.set(issue.key, parent.key);
	}
	// A loop in the export would leave items as each other's ancestors. Each item is
	// visited once, so a long chain of parents stays cheap.
	let loops = 0;
	const done = new Set<string>();
	for (const start of parentOf.keys()) {
		if (done.has(start)) continue;
		const path = new Set<string>();
		let at: string | undefined = start;
		let last = start;
		while (at && !done.has(at)) {
			if (path.has(at)) {
				parentOf.delete(last);
				loops++;
				break;
			}
			path.add(at);
			last = at;
			at = parentOf.get(at);
		}
		for (const key of path) done.add(key);
	}
	if (orphanedSubTasks > 0) {
		warnings.push(
			`${orphanedSubTasks} sub-task(s) have a parent that isn't in this import (or is in another project) and come across as top-level items.`,
		);
	}
	if (loops > 0) {
		warnings.push(
			`${loops} item(s) were their own ancestor in the export and come across as top-level items.`,
		);
	}

	// ---- Relations --------------------------------------------------------------
	const relations: tables["issue_relation"][] = [];
	const pairs = new Set<string>();
	const relationCountByProject = new Map<string, number>();
	let unresolvedLinks = 0;
	const otherTypes = new Set<string>();
	const unresolvedByIssue = new Map<string, ImportLink[]>();
	for (const issue of items) {
		for (const link of issue.links) {
			const other = byKey.get(link.key);
			if (!other) {
				unresolvedLinks++;
				const list = unresolvedByIssue.get(issue.key) ?? [];
				list.push(link);
				unresolvedByIssue.set(issue.key, list);
				continue;
			}
			if (other.key === issue.key) continue;
			const kind = /block/i.test(link.type)
				? "blocks"
				: /duplicat/i.test(link.type)
					? "duplicates"
					: "relates";
			if (kind === "relates" && !/^relates?( to)?$/i.test(link.type.trim())) {
				otherTypes.add(link.type);
			}
			const [source, target] =
				link.direction === "outward" || kind === "relates"
					? [issue, other]
					: [other, issue];
			const pair = [source.key, target.key].sort().join("|");
			if (pairs.has(pair)) continue;
			pairs.add(pair);
			relations.push({
				id: crypto.randomUUID(),
				sourceId: issueId(source),
				targetId: issueId(target),
				type: kind,
				createdAt: ctx.now,
				createdBy: ctx.importerId,
			});
			for (const side of new Set([source.projectKey, target.projectKey])) {
				relationCountByProject.set(
					side,
					(relationCountByProject.get(side) ?? 0) + 1,
				);
			}
		}
	}
	if (unresolvedLinks > 0) {
		warnings.push(
			`${unresolvedLinks} issue link(s) point to items that aren't part of this import. They are listed in the footer of the item instead.`,
		);
	}
	if (otherTypes.size > 0) {
		warnings.push(
			`Link types other than Blocks, Duplicate and Relates are imported as "relates": ${[...otherTypes].slice(0, 5).join(", ")}.`,
		);
	}

	// ---- Sprints ----------------------------------------------------------------
	// An item carried over from sprint to sprint lists them all. It ends up in the last.
	const sprintOf = (issue: I) => issue.sprints.at(-1);
	const sprintItems = new Map<string, number>();
	for (const issue of items) {
		const sprint = sprintOf(issue);
		if (sprint) sprintItems.set(sprint, (sprintItems.get(sprint) ?? 0) + 1);
	}
	const sprintDates = new Map<string, { startDate: string; endDate: string }>();
	let skippedSprints = 0;
	for (const name of sprintItems.keys()) {
		const dates = mapping.sprints?.[name];
		if (!dates) {
			skippedSprints++;
		} else if (!v.is(Day, dates.startDate) || !v.is(Day, dates.endDate)) {
			errors.push(
				`Sprint "${name}": give it a start and an end date, or leave it out.`,
			);
		} else if (dates.endDate < dates.startDate) {
			errors.push(`Sprint "${name}" ends before it starts.`);
		} else if (daySpan(dates.startDate, dates.endDate) > MAX_CYCLE_DAYS) {
			errors.push(`Sprint "${name}" is longer than ${MAX_CYCLE_DAYS} days.`);
		} else {
			sprintDates.set(name, dates);
		}
	}
	if (skippedSprints > 0) {
		warnings.push(
			`${skippedSprints} sprint(s) have no dates and are skipped. Their items come across without a cycle.`,
		);
	}

	// ---- Releases ---------------------------------------------------------------
	// A version name, as a release takes it. Names that differ only in case are one
	// release, and the first spelling wins.
	const releaseName = (raw: string) =>
		clip(raw.trim(), RELEASE_NAME_MAX).trim();
	const versionsOf = (issue: I) => ({
		fix: issue.fixVersions ?? [],
		affects: issue.affectsVersions ?? [],
	});
	const releaseItems = new Map<string, { name: string; items: number }>();
	for (const issue of items) {
		const { fix, affects } = versionsOf(issue);
		const keys = new Set<string>();
		for (const raw of [...fix, ...affects]) {
			const name = releaseName(raw);
			if (!name) continue;
			const key = name.toLowerCase();
			if (!releaseItems.has(key)) releaseItems.set(key, { name, items: 0 });
			keys.add(key);
		}
		for (const key of keys) {
			(releaseItems.get(key) as { items: number }).items++;
		}
	}

	// ---- Custom fields ----------------------------------------------------------
	// Someone the import already knows by account id or name, and who they map to.
	const sourcePerson = (raw: string) =>
		names.has(raw) ? raw : (nameToKey.get(nameKey(raw)) ?? null);
	const personOf = (raw: string) => {
		const key = sourcePerson(raw);
		return key ? (matches.get(key)?.userId ?? null) : null;
	};
	const columns = (parsed.customFieldColumns ?? []).flatMap((column) => {
		const values = items.flatMap(
			(issue) => issue.customFields?.[column.name] ?? [],
		);
		const filled = items.filter(
			(issue) => (issue.customFields?.[column.name]?.length ?? 0) > 0,
		).length;
		if (filled === 0) return [];
		return [
			{
				...column,
				items: filled,
				distinct: new Set(values.map((value) => value.toLowerCase())).size,
				samples: [...new Set(values)].slice(0, 3),
				suggested: suggestFieldType(
					values,
					column.repeated,
					(raw) => sourcePerson(raw) !== null,
				),
			},
		];
	});
	// A project holds at most MAX_FIELDS_PER_PROJECT fields, so by default only the
	// columns with the most values come across.
	const byUse = [...columns].sort((a, b) => b.items - a.items);
	const onByDefault = new Set(
		byUse.slice(0, MAX_FIELDS_PER_PROJECT).map((column) => column.name),
	);
	const choiceOf = (name: string, suggested: ImportFieldType) =>
		mapping.customFields?.[name] ??
		(onByDefault.has(name) ? suggested : "skip");
	const chosenColumns = columns.flatMap((column) => {
		const choice = choiceOf(column.name, column.suggested);
		return choice === "skip" ? [] : [{ ...column, type: choice }];
	});
	if (columns.length > MAX_FIELDS_PER_PROJECT) {
		warnings.push(
			`${columns.length} custom fields have values, more than the ${MAX_FIELDS_PER_PROJECT} a project can have. By default only the ${MAX_FIELDS_PER_PROJECT} with the most values are imported.`,
		);
	}
	if (chosenColumns.length > MAX_FIELDS_PER_PROJECT) {
		errors.push(
			`A project can have up to ${MAX_FIELDS_PER_PROJECT} custom fields. Skip ${chosenColumns.length - MAX_FIELDS_PER_PROJECT} of the ${chosenColumns.length} you chose.`,
		);
	}
	const skippedByColumn = new Map<string, number>();

	// ---- Rows to write ----------------------------------------------------------
	const importerId = ctx.importerId;
	const writes: ProjectWrite[] = [];
	let datedNow = 0;
	for (const p of projectPlans) {
		if (!p.include) continue;
		const projectItems = items.filter((i) => i.projectKey === p.origin.key);

		const usedTargets = new Set<StateTarget>(
			projectItems.map((i) => targetOf(i.status)),
		);
		const targets = STATE_TARGETS.filter(
			(t) => t !== "cancelled" || usedTargets.has("cancelled"),
		);
		const states: tables["state"][] = targets.map((t) => ({
			id: crypto.randomUUID(),
			value: t,
			name: STATES[t].name,
			color: DEFAULTS.STATE_GROUP_COLORS[STATES[t].group],
			group: STATES[t].group,
			projectId: p.id,
			isDefault: t === "backlog",
			position: STATES[t].position,
			wipLimit: null,
			movableBy: "everyone",
		}));
		const stateId = (t: StateTarget) =>
			states.find((s) => s.value === t)?.id as string;

		const cycles = new Map<string, tables["cycle"]>();
		for (const issue of projectItems) {
			const sprint = sprintOf(issue);
			const dates = sprint ? sprintDates.get(sprint) : undefined;
			if (!sprint || !dates || cycles.has(sprint)) continue;
			cycles.set(sprint, {
				id: crypto.randomUUID(),
				projectId: p.id,
				name: sprint,
				startDate: dates.startDate,
				endDate: dates.endDate,
				goal: null,
				createdBy: importerId,
				createdAt: ctx.now,
			});
		}
		const byStart = [...cycles.values()].sort((a, b) =>
			a.startDate.localeCompare(b.startDate),
		);
		for (const [index, a] of byStart.entries()) {
			for (const b of byStart.slice(index + 1)) {
				if (b.startDate > a.endDate) break;
				errors.push(
					`Sprints "${a.name}" and "${b.name}" overlap in project ${p.id}. Cycles in a project can't share a day.`,
				);
			}
		}

		// One module per milestone name, whatever its case. The first spelling wins.
		const modules = new Map<string, tables["module"]>();
		const moduleOf = (issue: I) => {
			const name = clip(issue.milestone?.trim() ?? "", MODULE_NAME_MAX).trim();
			if (!name) return null;
			const key = name.toLowerCase();
			let module = modules.get(key);
			if (!module) {
				const info = parsed.milestones?.get(issue.milestone as string);
				module = {
					id: crypto.randomUUID(),
					projectId: p.id,
					name,
					description: clip(info?.description ?? "", MODULE_DESCRIPTION_MAX),
					leadId: null,
					targetDate:
						info?.targetDate && v.is(Day, info.targetDate)
							? info.targetDate
							: null,
					createdAt: ctx.now,
					createdBy: importerId,
				};
				modules.set(key, module);
			}
			return module.id;
		};

		const releases = new Map<string, tables["release"]>();
		const issueReleases: tables["issue_release"][] = [];
		const releaseOf = (raw: string) => {
			const name = releaseName(raw);
			if (!name) return null;
			const key = name.toLowerCase();
			let release = releases.get(key);
			if (!release) {
				release = {
					id: crypto.randomUUID(),
					projectId: p.id,
					name,
					description: "",
					startDate: null,
					releaseDate: null,
					status: "unreleased",
					position: releases.size,
					createdAt: ctx.now,
					createdBy: importerId,
					updatedAt: ctx.now,
				};
				releases.set(key, release);
			}
			return release;
		};

		// One resolution per name, whatever its case. The defaults come first.
		const resolutions = new Map<string, tables["resolution"]>(
			DEFAULTS.RESOLUTIONS.map((name, position) => [
				name.toLowerCase(),
				{ id: crypto.randomUUID(), projectId: p.id, name, position },
			]),
		);
		// Only a closed item has one. Left null, the project's default applies.
		const resolutionOf = (issue: I) => {
			const target = targetOf(issue.status);
			if (target !== "done" && target !== "cancelled") return null;
			const raw = profile.resolutionOf?.(issue) ?? "";
			const name = clip(raw.trim(), RESOLUTION_NAME_MAX).trim();
			if (!name) return null;
			const key = name.toLowerCase();
			let resolution = resolutions.get(key);
			if (!resolution) {
				resolution = {
					id: crypto.randomUUID(),
					projectId: p.id,
					name,
					position: resolutions.size,
				};
				resolutions.set(key, resolution);
			}
			return resolution.id;
		};

		const memberIds = new Set<string>();
		const rows: tables["issue"][] = [];
		const comments: tables["comment"][] = [];
		const webLinks: tables["issue_link"][] = [];
		// One label per name, whatever its case in the source. The first spelling wins.
		const labels = new Map<string, tables["label"]>();
		const issueLabels: tables["issue_label"][] = [];
		// Each project gets its own fields, with only the options its items use.
		const fields = new Map<
			string,
			PlannedCustomField & { byName: Map<string, CustomFieldOption> }
		>();
		const fieldValues: ProjectWrite["customFieldValues"] = [];

		// The project is new, so its backlog order is the order of the file.
		const ranks = generateNKeysBetween(null, null, projectItems.length);
		for (const [index, issue] of projectItems.entries()) {
			const assignee = person(issue.assignee, issue.assigneeId);
			const reporter = person(issue.reporter, issue.reporterId);
			const assigneeId = userIdOf(assignee);
			const reporterId = userIdOf(reporter);
			if (assigneeId) memberIds.add(assigneeId);
			if (reporterId) memberIds.add(reporterId);

			const created = issue.createdAt ?? ctx.now;
			if (issue.createdAt === null) datedNow++;

			const values: Record<string, CustomFieldValue> = {};
			const skippedLines: string[] = [];
			for (const column of chosenColumns) {
				const raws = issue.customFields?.[column.name] ?? [];
				if (raws.length === 0) continue;
				let field = fields.get(column.name);
				if (!field) {
					field = {
						id: crypto.randomUUID(),
						name: column.name,
						type: column.type,
						options: [],
						byName: new Map(),
					};
					fields.set(column.name, field);
				}
				const target = field;
				const converted = convertValues(column.type, raws, {
					option: (name) => {
						const key = name.toLowerCase();
						const known = target.byName.get(key);
						if (known) return known;
						if (target.options.length >= MAX_OPTIONS_PER_FIELD) return null;
						const option = { id: crypto.randomUUID(), name };
						target.options.push(option);
						target.byName.set(key, option);
						return option;
					},
					person: personOf,
				});
				if (converted.value !== null) {
					values[target.id] = converted.value;
					if (column.type === "person") {
						memberIds.add(converted.value as string);
					}
				}
				for (const { raw, reason } of converted.skipped) {
					skippedLines.push(
						`${clip(column.name, 64)} (skipped, ${reason}): ${clip(raw, 200)}`,
					);
				}
				if (converted.skipped.length > 0) {
					skippedByColumn.set(
						column.name,
						(skippedByColumn.get(column.name) ?? 0) + converted.skipped.length,
					);
				}
			}

			const title = issue.summary.trim() || issue.key;
			const longTitle = title.length > TITLE_MAX;
			const footer = clip(
				footerOf(issue, profile, {
					assignee: assigneeId ? null : assignee,
					reporter,
					fullTitle: longTitle ? title : null,
					unresolved: unresolvedByIssue.get(issue.key) ?? [],
					customSkipped: skippedLines,
				}),
				FOOTER_MAX,
			);
			const body = profile.rewrite(issue.description, names).trimEnd();
			const room = DESCRIPTION_MAX - footer.length - 2;
			const description =
				(body.length > room
					? clip(body, room - TRUNCATED.length) + TRUNCATED
					: body) +
				(body ? "\n\n" : "") +
				footer;

			const id = issueId(issue);
			if (Object.keys(values).length > 0) {
				fieldValues.push({ issueId: id, values });
			}
			rows.push({
				id,
				assignee: assigneeId,
				state: stateId(targetOf(issue.status)),
				title: longTitle ? `${clip(title, TITLE_MAX - 1)}…` : title,
				description,
				type: profile.typeOf(issue),
				priority: profile.priorityOf(issue),
				parentId: parentOf.has(issue.key)
					? issueId(byKey.get(parentOf.get(issue.key) as string) as I)
					: null,
				cycleId: cycles.get(sprintOf(issue) ?? "")?.id ?? null,
				moduleId: moduleOf(issue),
				dueDate: issue.dueDate,
				estimate: issue.estimate,
				rank: ranks[index] as string,
				workspaceId: ctx.workspaceId,
				projectId: p.id,
				createdAt: created,
				updatedAt: issue.updatedAt ?? created,
				createdBy: reporterId,
				updatedBy: null,
				deletedAt: null,
				deletedBy: null,
				resolutionId: resolutionOf(issue),
			});

			for (const comment of issue.comments) {
				const who = author(comment.author);
				const authorId = userIdOf(who);
				if (authorId) memberIds.add(authorId);
				const text = profile.rewrite(comment.body, names).trim();
				const prefix = authorId
					? ""
					: `Comment by ${clip(who?.name ?? `an unknown ${tracker} user`, 100)} in ${tracker}:\n\n`;
				const full = prefix + text;
				comments.push({
					id: crypto.randomUUID(),
					issueId: id,
					authorId,
					body:
						full.length > COMMENT_MAX
							? clip(full, COMMENT_MAX - TRUNCATED.length) + TRUNCATED
							: full,
					createdAt: comment.createdAt ?? created,
					editedAt: null,
					replyToId: null,
					automationRuleName: null,
				});
			}

			const versions = versionsOf(issue);
			for (const kind of ["fix", "affects"] as const) {
				const onList = new Set<string>();
				for (const raw of versions[kind]) {
					const release = releaseOf(raw);
					if (!release || onList.has(release.id)) continue;
					if (onList.size >= RELEASES_PER_KIND_MAX) break;
					onList.add(release.id);
					issueReleases.push({ issueId: id, releaseId: release.id, kind });
				}
			}

			const onItem = new Set<string>();
			for (const sourceLabel of issue.labels) {
				const name = clip(sourceLabel.trim(), LABEL_NAME_MAX).trim();
				if (!name) continue;
				const key = name.toLowerCase();
				let label = labels.get(key);
				if (!label) {
					label = {
						id: crypto.randomUUID(),
						projectId: p.id,
						name,
						color:
							parsed.labelColors?.get(sourceLabel.trim().toLowerCase()) ??
							(LABEL_COLORS[labels.size % LABEL_COLORS.length] as string),
						createdAt: ctx.now,
					};
					labels.set(key, label);
				}
				if (onItem.has(label.id)) continue;
				onItem.add(label.id);
				issueLabels.push({ issueId: id, labelId: label.id });
			}

			if (issue.url && isValidWebUrl(issue.url)) {
				webLinks.push({
					id: crypto.randomUUID(),
					issueId: id,
					url: issue.url,
					title: clip(`${tracker} ${issue.key}`, 200),
					createdBy: importerId,
					createdAt: ctx.now,
				});
			}
		}

		const memberRows: tables["auth_space_member"][] = [
			{
				id: crypto.randomUUID(),
				spaceId: p.id,
				userId: importerId,
				role: "admin",
				createdAt: ctx.now,
			},
			...[...memberIds]
				.filter((userId) => userId !== importerId)
				.map((userId) => ({
					id: crypto.randomUUID(),
					spaceId: p.id,
					userId,
					role: "member" as const,
					createdAt: ctx.now,
				})),
		];

		writes.push({
			space: {
				id: p.id,
				name: p.name,
				ownerId: importerId,
				createdAt: ctx.now,
				updatedAt: ctx.now,
			},
			members: memberRows,
			project: {
				id: p.id,
				name: p.name,
				description: clip(p.origin.description, PROJECT_DESCRIPTION_MAX) || "",
				access: p.access,
				leadUserId: null,
				defaultAssigneeUserId: null,
				workspaceId: ctx.workspaceId,
				spaceId: p.id,
				image: null,
				icon: "AppWindowIcon",
				createdBy: importerId,
				createdAt: ctx.now,
				updatedAt: ctx.now,
				archivedAt: null,
				archivedBy: null,
				backgroundImage: null,
				boardOpensOnCurrentCycle: 0,
				intake: 0,
				anonymousIntake: 0,
			},
			counter: {
				projectId: p.id,
				lastNumber: Math.max(...projectItems.map((i) => i.number)),
			},
			states,
			resolutions: [...resolutions.values()],
			issueTypes: defaultIssueTypes(p.id),
			cycles: byStart,
			modules: [...modules.values()],
			releases: [...releases.values()],
			issueReleases,
			record: {
				id: crypto.randomUUID(),
				workspaceId: ctx.workspaceId,
				source: profile.source,
				sourceKey: p.origin.key,
				projectId: p.id,
				importedBy: importerId,
				importedAt: ctx.now,
				itemCount: rows.length,
			},
			issues: rows,
			comments,
			webLinks,
			labels: [...labels.values()],
			issueLabels,
			// In column order, whichever item used a field first.
			customFields: chosenColumns.flatMap((column) => {
				const field = fields.get(column.name);
				if (!field) return [];
				const { byName: _, ...planned } = field;
				return [planned];
			}),
			customFieldValues: fieldValues,
		});
	}
	const skippedValues = [...skippedByColumn.values()].reduce(
		(sum, count) => sum + count,
		0,
	);
	if (skippedValues > 0) {
		warnings.push(
			`${skippedValues} custom field value(s) don't fit the type chosen for their field and are skipped: ${[
				...skippedByColumn,
			]
				.slice(0, 5)
				.map(([name, count]) => `${name} (${count})`)
				.join(", ")}. Each item's description lists the values it had.`,
		);
	}
	if (datedNow > 0) {
		warnings.push(
			`${datedNow} work item(s) have no creation date and are dated at the time of the import.`,
		);
	}

	// ---- The dry run ------------------------------------------------------------
	const dryProjects: DryRunProject[] = projectPlans.map((p) => {
		const write = writes.find((w) => w.project.id === p.id && p.include);
		return {
			sourceKey: p.origin.key,
			sourceName: p.origin.name,
			include: p.include,
			id: p.id,
			name: p.name,
			access: p.access,
			idProblem: problemOf(p),
			alreadyImported: p.imported,
			states: write ? write.states.map((s) => s.name) : [],
			workItems: write?.issues.length ?? 0,
			subItems: write?.issues.filter((i) => i.parentId).length ?? 0,
			comments: write?.comments.length ?? 0,
			relations: relationCountByProject.get(p.origin.key) ?? 0,
			webLinks: write?.webLinks.length ?? 0,
			labels: write?.labels.length ?? 0,
			members: write ? write.members.length : 0,
			cycles: write?.cycles.length ?? 0,
			modules: write?.modules.length ?? 0,
			releases: write?.releases.length ?? 0,
			customFields: write?.customFields.length ?? 0,
		};
	});

	const dryRun: DryRun = {
		projects: dryProjects,
		statuses: [...statusInfo]
			.map(([name, info]) => ({
				name,
				category: info.category,
				count: info.count,
				target: targetOf(name),
			}))
			.sort((a, b) => b.count - a.count),
		users: [...userStats]
			.map(([key, info]) => {
				const match = matches.get(key);
				return {
					key,
					name: info.name,
					assigned: info.assigned,
					comments: info.comments,
					userId: match?.userId ?? null,
					matchedBy: match?.by ?? null,
				};
			})
			.sort((a, b) => a.name.localeCompare(b.name)),
		sprints: [...sprintItems].map(([name, count]) => ({
			name,
			items: count,
			startDate: mapping.sprints?.[name]?.startDate ?? null,
			endDate: mapping.sprints?.[name]?.endDate ?? null,
		})),
		releases: [...releaseItems.values()],
		customFields: columns.map((column) => ({
			name: column.name,
			items: column.items,
			distinct: column.distinct,
			repeated: column.repeated,
			samples: column.samples,
			suggested: column.suggested,
			choice: choiceOf(column.name, column.suggested),
			skippedValues: skippedByColumn.get(column.name) ?? 0,
		})),
		candidates: ctx.candidates.map((c) => ({
			id: c.id,
			displayName: c.displayName,
			email: c.email,
		})),
		totals: {
			projects: writes.length,
			workItems: writes.reduce((n, w) => n + w.issues.length, 0),
			subItems: writes.reduce(
				(n, w) => n + w.issues.filter((i) => i.parentId).length,
				0,
			),
			comments: writes.reduce((n, w) => n + w.comments.length, 0),
			relations: relations.length,
			cycles: writes.reduce((n, w) => n + w.cycles.length, 0),
			modules: writes.reduce((n, w) => n + w.modules.length, 0),
			releases: writes.reduce((n, w) => n + w.releases.length, 0),
			customFields: writes.reduce((n, w) => n + w.customFields.length, 0),
		},
		warnings,
		errors,
	};

	return { dryRun, projects: writes, relations };
}

function footerOf<I extends ImportIssue>(
	issue: I,
	profile: SourceProfile<I>,
	extra: {
		assignee: Resolved | null;
		reporter: Resolved | null;
		fullTitle: string | null;
		unresolved: ImportLink[];
		customSkipped: string[];
	},
) {
	const tracker = profile.name;
	const lines = ["---", `Imported from ${tracker}: ${issue.key}`];
	if (extra.fullTitle) lines.push(`Full title: ${clip(extra.fullTitle, 500)}`);
	if (issue.status) lines.push(`${tracker} status: ${clip(issue.status, 100)}`);
	lines.push(...profile.footerLines(issue));
	if (extra.reporter) lines.push(`Reporter: ${clip(extra.reporter.name, 100)}`);
	if (extra.assignee) {
		lines.push(`${tracker} assignee: ${clip(extra.assignee.name, 100)}`);
	}
	for (const link of extra.unresolved.slice(0, 20)) {
		lines.push(
			`${tracker} link (${clip(link.type, 50)}, ${link.direction}): ${link.key}`,
		);
	}
	lines.push(...extra.customSkipped.slice(0, 20));
	return lines.join("\n");
}
