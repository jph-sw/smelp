import { ORPCError } from "@orpc/server";
import { DB, DEFAULTS, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import type { TransactionSQL } from "bun";

// An item's resolution says why it was closed. Triggers (see the
// issue_resolution migration) give an item entering a completed or cancelled
// state its project's default and clear it when the item leaves, on every
// write path. This module covers what a caller chooses on top of that.

const sql = new DB().sqlite;
type Sql = typeof sql | TransactionSQL;

const isClosed = (group: string | undefined) =>
	group === "completed" || group === "cancelled";

/** The list a new project starts with. */
export function defaultResolutions(projectId: string): tables["resolution"][] {
	return DEFAULTS.RESOLUTIONS.map((name, position) => ({
		id: crypto.randomUUID(),
		projectId,
		name,
		position,
	}));
}

export async function resolutionsOf(
	projectId: string,
	db: Sql = sql,
): Promise<tables["resolution"][]> {
	return (await db`
		SELECT * FROM resolution WHERE projectId = ${projectId}
		ORDER BY position, rowid
	`) as tables["resolution"][];
}

/**
 * Sets the resolution a caller chose for an item, before its state is written:
 * the state's trigger only fills in a resolution when there is none, so the
 * choice stays. The item must end up in a completed or cancelled state.
 * Returns whether the resolution changed.
 */
export async function chooseResolution(
	tx: TransactionSQL,
	item: Pick<tables["issue"], "id" | "projectId" | "resolutionId">,
	nextStateId: string,
	resolutionId: string | undefined,
): Promise<boolean> {
	if (resolutionId === undefined) return false;
	const [resolution] = (await tx`
		SELECT id FROM resolution WHERE id = ${resolutionId} AND projectId = ${item.projectId}
	`) as Pick<tables["resolution"], "id">[];
	if (!resolution) {
		throw new ORPCError("BAD_REQUEST", {
			message: "The resolution must be one of this project's resolutions",
		});
	}
	const [state] = (await tx`
		SELECT "group" FROM state WHERE id = ${nextStateId}
	`) as Pick<tables["state"], "group">[];
	if (!isClosed(state?.group)) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Only a completed or cancelled work item has a resolution",
		});
	}
	if (resolution.id === item.resolutionId) return false;
	await tx`UPDATE issue SET resolutionId = ${resolution.id} WHERE id = ${item.id}`;
	return true;
}

async function resolutionName(id: string | null) {
	if (!id) return null;
	const [found] = (await sql`
		SELECT name FROM resolution WHERE id = ${id}
	`) as Pick<tables["resolution"], "name">[];
	return found?.name ?? null;
}

/**
 * Logs a resolution the caller chose, by name, so the entry still reads well
 * after a rename. The one a trigger fills in on closing isn't logged: the state
 * change already says the item was closed.
 */
export async function emitResolutionChange(
	before: Pick<tables["issue"], "resolutionId">,
	after: tables["issue"],
	actorId: string,
) {
	eventBus.emit({
		type: "issue.updated",
		workspaceId: after.workspaceId,
		actorId,
		entityId: after.id,
		payload: {
			projectId: after.projectId,
			title: after.title,
			field: "resolution",
			oldValue: await resolutionName(before.resolutionId),
			newValue: await resolutionName(after.resolutionId),
		},
	});
}

/**
 * After a state changes group, gives its items a resolution or takes it away.
 * Writing an item's state runs the triggers that keep that rule, even when
 * the value stays the same.
 */
export async function reapplyResolutions(tx: TransactionSQL, stateId: string) {
	await tx`UPDATE issue SET state = state WHERE state = ${stateId}`;
}

/**
 * The resolution of the same name in another project, for an item moving
 * there, or null to let the target's default apply.
 */
export async function sameResolutionIn(
	tx: TransactionSQL,
	resolutionId: string | null,
	projectId: string,
): Promise<string | null> {
	if (!resolutionId) return null;
	const [match] = (await tx`
		SELECT target.id FROM resolution source
		JOIN resolution target
			ON target.projectId = ${projectId} AND lower(target.name) = lower(source.name)
		WHERE source.id = ${resolutionId}
	`) as Pick<tables["resolution"], "id">[];
	return match?.id ?? null;
}
