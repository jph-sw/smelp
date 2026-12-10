import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import type { SQL } from "bun";
import type { Access } from "./access";

const sql = new DB().sqlite;

/*
  Who may move work items into a state (SMELP-340). Each state says it in
  movableBy; project admins may always move items, whatever it says. Forge PR
  rules and automation rules write the state directly and act as an admin would,
  so they never come through here.
*/

export const isProjectAdmin = (access: Access) =>
	access.kind === "instanceAdmin" ||
	(access.kind === "member" && access.role === "admin");

type Target = Pick<tables["state"], "id" | "name" | "movableBy" | "isDefault">;

async function namedMovers(db: SQL, stateId: string) {
	return (await db`
		SELECT state_mover.userId, auth_user.displayName
		FROM state_mover JOIN auth_user ON auth_user.id = state_mover.userId
		WHERE state_mover.stateId = ${stateId}
		ORDER BY auth_user.displayName COLLATE NOCASE
	`) as { userId: string; displayName: string }[];
}

/** Says who may move items into the state, for an error a person can act on. */
function whoCan(target: Target, movers: { displayName: string }[]) {
	const who =
		target.movableBy === "assignee"
			? "the item's assignee and project admins"
			: target.movableBy === "members" && movers.length > 0
				? `${movers.map((mover) => mover.displayName).join(", ")} and project admins`
				: "project admins";
	return `Only ${who} can move work items to ${target.name}.`;
}

/**
 * Refuses moving work items into a state the caller may not move them to.
 * `assignees` are the items' assignees after the change, one per item moved.
 * A new item may always start in the project's default state, where new items
 * land, so `creating` lets that one through.
 */
export async function requireMayMoveInto(
	db: SQL,
	{
		access,
		userId,
		stateId,
		assignees,
		creating = false,
	}: {
		access: Access;
		userId: string;
		stateId: string;
		assignees: (string | null)[];
		creating?: boolean;
	},
) {
	const [target] = (await db`
		SELECT id, name, movableBy, isDefault FROM state WHERE id = ${stateId}
	`) as Target[];
	if (
		!target ||
		target.movableBy === "everyone" ||
		(creating && target.isDefault) ||
		isProjectAdmin(access)
	) {
		return;
	}

	const movers =
		target.movableBy === "members" ? await namedMovers(db, target.id) : [];
	const allowed =
		target.movableBy === "assignee"
			? assignees.every((assignee) => assignee === userId)
			: target.movableBy === "members"
				? movers.some((mover) => mover.userId === userId)
				: false;
	if (!allowed) {
		throw new ORPCError("FORBIDDEN", { message: whoCan(target, movers) });
	}
}

/** The states with the people each names as allowed to move items into it. */
export async function withMoverIds<T extends Pick<tables["state"], "id">>(
	states: T[],
): Promise<(T & { moverIds: string[] })[]> {
	const rows = (
		states.length === 0
			? []
			: await sql`
				SELECT stateId, userId FROM state_mover
				WHERE stateId IN ${sql(states.map((state) => state.id))}
			`
	) as tables["state_mover"][];
	return states.map((state) => ({
		...state,
		moverIds: rows
			.filter((row) => row.stateId === state.id)
			.map((row) => row.userId),
	}));
}
