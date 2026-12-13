import { ORPCError } from "@orpc/server";
import { DB, DEFAULTS, type IssueTypeKind, type tables } from "@smelp/db";
import type { TransactionSQL } from "bun";

// A project's work item types live in issue_type (see the issue_types
// migration). Items and templates name their type in `type`, behind a foreign
// key to the type's (projectId, name). Names compare without case, so callers
// may pass any case and get the type's own name back.

const sql = new DB().sqlite;
type Sql = typeof sql | TransactionSQL;

/** The types a new project starts with. */
export function defaultIssueTypes(projectId: string): tables["issue_type"][] {
	return DEFAULTS.ISSUE_TYPES.map((type, position) => ({
		id: crypto.randomUUID(),
		projectId,
		...type,
		position,
	}));
}

export async function issueTypesOf(
	projectId: string,
	db: Sql = sql,
): Promise<tables["issue_type"][]> {
	return (await db`
		SELECT * FROM issue_type WHERE projectId = ${projectId}
		ORDER BY position, rowid
	`) as tables["issue_type"][];
}

/** The project's type of that name, in any case, or undefined. */
export async function findIssueType(
	projectId: string,
	name: string,
	db: Sql = sql,
): Promise<tables["issue_type"] | undefined> {
	return (
		await db`
			SELECT * FROM issue_type
			WHERE projectId = ${projectId} AND name = ${name.trim()}
		`
	)[0] as tables["issue_type"] | undefined;
}

/** The type a caller named, or BAD_REQUEST listing the project's types. */
export async function requireIssueType(
	projectId: string,
	name: string,
	db: Sql = sql,
): Promise<tables["issue_type"]> {
	const type = await findIssueType(projectId, name, db);
	if (type) return type;
	const names = (await issueTypesOf(projectId, db)).map((t) => t.name);
	throw new ORPCError("BAD_REQUEST", {
		message: `${projectId} has no work item type "${name.trim()}". Its types are ${names.join(", ")}.`,
	});
}

/** A new item's type when the caller names none: the project's first. */
export async function defaultIssueType(
	projectId: string,
	db: Sql = sql,
): Promise<tables["issue_type"]> {
	const [first] = await issueTypesOf(projectId, db);
	if (!first) throw new Error(`Project ${projectId} has no work item types`);
	return first;
}

/**
 * The type an item takes when it moves to another project: the one of the same
 * name, else the first of the same kind, else the project's first.
 */
export async function matchingIssueType(
	from: Pick<tables["issue_type"], "name" | "kind">,
	projectId: string,
	db: Sql = sql,
): Promise<tables["issue_type"]> {
	const types = await issueTypesOf(projectId, db);
	const lower = from.name.toLowerCase();
	const match =
		types.find((type) => type.name.toLowerCase() === lower) ??
		types.find((type) => type.kind === from.kind) ??
		types[0];
	if (!match) throw new Error(`Project ${projectId} has no work item types`);
	return match;
}

/** The kind of an item's type, for code that treats epics or bugs apart. */
export async function kindOf(
	projectId: string,
	name: string,
	db: Sql = sql,
): Promise<IssueTypeKind | undefined> {
	return (await findIssueType(projectId, name, db))?.kind;
}
