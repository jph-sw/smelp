import { ORPCError } from "@orpc/server";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

type Query = (
	strings: TemplateStringsArray,
	...values: unknown[]
) => PromiseLike<unknown>;

type Ranked = { id: string; rank: string };

/** Where a moved item goes: directly above or directly below another item. */
export type Placement = { before: string } | { after: string };

/** The rank that puts a new item at the bottom of the project's order. */
export async function rankAtEnd(tx: Query, projectId: string) {
	const last = (
		(await tx`SELECT max(rank) AS rank FROM issue WHERE projectId = ${projectId}`) as {
			rank: string | null;
		}[]
	)[0];
	return generateKeyBetween(last?.rank ?? null, null);
}

export function requireValidPlacement(itemId: string, placement: Placement) {
	const anchor = "before" in placement ? placement.before : placement.after;
	if (anchor === itemId) {
		throw new ORPCError("BAD_REQUEST", {
			message: "A work item can't be moved next to itself",
		});
	}
	return anchor;
}

/**
 * Rebalance a project's ranks once a key grows past this length so repeated
 * moves into the same gap don't let fractional-index keys grow unbounded.
 */
export const MAX_RANK_LENGTH = 16;

/**
 * Writes the rank that places the item next to the anchor, and returns it. Run it
 * inside a transaction, so the neighbours it reads are still there when it writes.
 */
export async function moveRank(
	tx: Query,
	item: { id: string; projectId: string },
	placement: Placement,
) {
	const anchorId = requireValidPlacement(item.id, placement);
	const anchor = (
		(await tx`
			SELECT id, rank FROM issue
			WHERE id = ${anchorId} AND projectId = ${item.projectId}
		`) as Ranked[]
	)[0];
	if (!anchor) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Work items can only be moved next to items in the same project",
		});
	}

	const isBefore = "before" in placement;
	const neighbour = await findNeighbour(
		tx,
		item.projectId,
		item.id,
		anchor,
		isBefore,
	);
	const lower = isBefore ? neighbour : anchor;
	const upper = isBefore ? anchor : neighbour;

	if (lower && upper && lower.rank === upper.rank) {
		await separateTie(tx, item.projectId, item.id, lower, upper);
	}

	const rank = generateKeyBetween(lower?.rank ?? null, upper?.rank ?? null);
	await tx`UPDATE issue SET rank = ${rank} WHERE id = ${item.id}`;

	if (
		rank.length > MAX_RANK_LENGTH ||
		(lower?.rank.length ?? 0) > MAX_RANK_LENGTH ||
		(upper?.rank.length ?? 0) > MAX_RANK_LENGTH
	) {
		return await rebalanceProject(tx, item.projectId, item.id);
	}

	return rank;
}

async function findNeighbour(
	tx: Query,
	projectId: string,
	excludeId: string,
	anchor: Ranked,
	before: boolean,
): Promise<Ranked | undefined> {
	if (before) {
		return (
			(await tx`
				SELECT id, rank FROM issue
				WHERE projectId = ${projectId}
					AND rank <= ${anchor.rank}
					AND id != ${excludeId}
					AND (rank < ${anchor.rank} OR id < ${anchor.id})
				ORDER BY rank DESC, id DESC
				LIMIT 1
			`) as Ranked[]
		)[0];
	}
	return (
		(await tx`
			SELECT id, rank FROM issue
			WHERE projectId = ${projectId}
				AND rank >= ${anchor.rank}
				AND id != ${excludeId}
				AND (rank > ${anchor.rank} OR id > ${anchor.id})
			ORDER BY rank ASC, id ASC
			LIMIT 1
		`) as Ranked[]
	)[0];
}

// Items with the same rank are told apart only by id, and no key fits between two
// equal ones. Spreading that run of items over the space around it, in its current
// order, opens the gap without moving anything.
async function separateTie(
	tx: Query,
	projectId: string,
	excludeId: string,
	lower: Ranked,
	upper: Ranked,
) {
	const tied = (await tx`
		SELECT id, rank FROM issue
		WHERE projectId = ${projectId} AND rank = ${lower.rank} AND id != ${excludeId}
		ORDER BY id
	`) as Ranked[];

	const beforeTie =
		(
			(await tx`
				SELECT rank FROM issue
				WHERE projectId = ${projectId} AND rank < ${lower.rank} AND id != ${excludeId}
				ORDER BY rank DESC
				LIMIT 1
			`) as { rank: string }[]
		)[0]?.rank ?? null;

	const afterTie =
		(
			(await tx`
				SELECT rank FROM issue
				WHERE projectId = ${projectId} AND rank > ${lower.rank} AND id != ${excludeId}
				ORDER BY rank ASC
				LIMIT 1
			`) as { rank: string }[]
		)[0]?.rank ?? null;

	const ranks = generateNKeysBetween(beforeTie, afterTie, tied.length);
	const updates: [string, string][] = [];
	for (const [offset, row] of tied.entries()) {
		const rank = ranks[offset] as string;
		updates.push([row.id, rank]);
		if (row.id === lower.id) lower.rank = rank;
		if (row.id === upper.id) upper.rank = rank;
	}
	await writeRanks(tx, updates);
}

async function rebalanceProject(tx: Query, projectId: string, movedId: string) {
	const ordered = (await tx`
		SELECT id FROM issue
		WHERE projectId = ${projectId}
		ORDER BY rank, id
	`) as { id: string }[];
	const ranks = generateNKeysBetween(null, null, ordered.length);
	const updates: [string, string][] = [];
	let movedRank = "";
	for (const [index, row] of ordered.entries()) {
		const rank = ranks[index] as string;
		updates.push([row.id, rank]);
		if (row.id === movedId) movedRank = rank;
	}
	await writeRanks(tx, updates);
	return movedRank;
}

async function writeRanks(tx: Query, updates: [string, string][]) {
	if (updates.length === 0) return;
	await tx`
		UPDATE issue
		SET rank = rebalanced.rank
		FROM (
			SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS rank
			FROM json_each(${JSON.stringify(updates)})
		) AS rebalanced
		WHERE issue.id = rebalanced.id
	`;
}
