import { ORPCError } from "@orpc/server";
import { DB } from "@smelp/db";
import type { SQL } from "bun";

const sql = new DB().sqlite;

type Named = { id: string; name: string };

/**
 * Why a project's rules refuse moving an item from one state to another, or
 * null when they allow it. A project that lists no moves allows every one, and
 * staying in the same state is never a move. Project admins are bound too.
 */
export async function moveRefusal(
	tx: SQL,
	projectId: string,
	fromStateId: string,
	toStateId: string,
): Promise<{ message: string; allowedStates: string[] } | null> {
	if (fromStateId === toStateId) return null;
	const [restricted] = await tx`
		SELECT 1 FROM state_transition WHERE projectId = ${projectId} LIMIT 1
	`;
	if (!restricted) return null;

	const allowed = (await tx`
		SELECT state.id, state.name FROM state_transition
		JOIN state ON state.id = state_transition.toStateId
		WHERE state_transition.projectId = ${projectId}
			AND state_transition.fromStateId = ${fromStateId}
		ORDER BY state.position, state.rowid
	`) as Named[];
	if (allowed.some((state) => state.id === toStateId)) return null;

	const names = (await tx`
		SELECT id, name FROM state WHERE id IN ${tx([fromStateId, toStateId])}
	`) as Named[];
	const nameOf = (id: string) =>
		names.find((state) => state.id === id)?.name ?? "a deleted state";
	const from = nameOf(fromStateId);
	const allowedStates = allowed.map((state) => state.name);
	const next =
		allowedStates.length > 0
			? `From "${from}" it can move to: ${allowedStates.join(", ")}.`
			: `This project doesn't let items leave "${from}".`;
	return {
		message: `This project doesn't allow moving a work item from "${from}" to "${nameOf(toStateId)}". ${next}`,
		allowedStates,
	};
}

/** Throws when the project's rules refuse the move; the error names the states it may go to. */
export async function requireMoveAllowed(
	tx: SQL,
	projectId: string,
	fromStateId: string,
	toStateId: string,
	itemKey?: string,
) {
	const refusal = await moveRefusal(tx, projectId, fromStateId, toStateId);
	if (!refusal) return;
	throw new ORPCError("BAD_REQUEST", {
		message: itemKey ? `${itemKey}: ${refusal.message}` : refusal.message,
		data: { allowedStates: refusal.allowedStates },
	});
}

/** The moves a project allows, or an empty list when it allows every move. */
export async function transitionsOf(projectId: string, tx: SQL = sql) {
	return (await tx`
		SELECT fromStateId AS "from", toStateId AS "to" FROM state_transition
		WHERE projectId = ${projectId}
		ORDER BY rowid
	`) as { from: string; to: string }[];
}

/**
 * In a project that restricts moves, lets items move between a new state and
 * every other state, so it is reachable right away and admins narrow it from
 * there. A project without rules stays without them.
 */
export async function allowEveryMoveWith(
	tx: SQL,
	projectId: string,
	stateId: string,
	others: { id: string }[],
) {
	const [restricted] = await tx`
		SELECT 1 FROM state_transition WHERE projectId = ${projectId} LIMIT 1
	`;
	if (!restricted || others.length === 0) return;
	const rows = others.flatMap(({ id }) => [
		{ projectId, fromStateId: id, toStateId: stateId },
		{ projectId, fromStateId: stateId, toStateId: id },
	]);
	await tx`INSERT INTO state_transition ${tx(rows)}`;
}
