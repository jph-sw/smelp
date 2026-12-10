import { ORPCError } from "@orpc/server";
import { DB, type tables, Utils } from "@smelp/db";
import { eventBus, type StateChange } from "@smelp/events";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { freezeCompleted } from "../lib/cycle-snapshot";
import { reapplyResolutions } from "../lib/resolution";
import { allowEveryMoveWith } from "../lib/workflow-transitions";
import { base } from "../orpc";

const sql = new DB().sqlite;
const utils = new Utils();

const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(32));
const Color = v.pipe(v.string(), v.regex(/^#[0-9a-fA-F]{6}$/));
const Group = v.picklist([
	"backlog",
	"unstarted",
	"started",
	"completed",
	"cancelled",
]);
// Null clears the limit.
const WipLimit = v.nullable(
	v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(999)),
);

async function requireManageableState(headers: Headers, stateId: string) {
	await requireUser(headers);

	const state = (await sql`SELECT * FROM state WHERE id = ${stateId}`)[0] as
		| tables["state"]
		| undefined;
	if (!state) throw new ORPCError("NOT_FOUND");

	const { caller, project } = await requireProjectPermission(
		headers,
		state.projectId,
		"space:update",
	);

	return { state, caller, project };
}

// Who did it and where, shared by every state event.
const eventBase = (
	caller: { userId: string },
	project: tables["project"],
	entityId: string,
) => ({
	workspaceId: project.workspaceId,
	actorId: caller.userId,
	entityId,
});

export const createState = base
	.input(
		v.object({
			projectId: v.string(),
			name: Name,
			color: Color,
			group: Group,
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller, project } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:update",
		);

		// Under the write lock, so a state another process adds at the same time
		// can't take the same position.
		const state = await sql.begin("IMMEDIATE", async (tx) => {
			const { next } = (
				await tx`SELECT COALESCE(MAX(position), -1) + 1 AS next FROM state WHERE projectId = ${input.projectId}`
			)[0] as { next: number };

			const state: tables["state"] = {
				id: crypto.randomUUID(),
				value: utils.toSlug(input.name),
				name: input.name,
				color: input.color,
				group: input.group,
				projectId: input.projectId,
				isDefault: false,
				position: next,
				wipLimit: null,
				movableBy: "everyone",
			};
			const others = (await tx`
				SELECT id FROM state WHERE projectId = ${input.projectId}
			`) as { id: string }[];
			await tx`INSERT INTO state ${tx(state)}`;
			await allowEveryMoveWith(tx, input.projectId, state.id, others);
			return state;
		});

		eventBus.emit({
			...eventBase(caller, project, state.id),
			type: "state.created",
			payload: {
				projectId: project.id,
				projectName: project.name,
				name: state.name,
				group: state.group,
			},
		});

		return state;
	});

export const updateState = base
	.input(
		v.object({
			id: v.string(),
			name: v.optional(Name),
			color: v.optional(Color),
			group: v.optional(Group),
			// A project always has one default, so it can only be moved, not cleared.
			isDefault: v.optional(v.literal(true)),
			wipLimit: v.optional(WipLimit),
		}),
	)
	.handler(async ({ input, context }) => {
		const { state, caller, project } = await requireManageableState(
			context.headers,
			input.id,
		);
		const next = {
			name: input.name ?? state.name,
			color: input.color ?? state.color,
			group: input.group ?? state.group,
			wipLimit: input.wipLimit === undefined ? state.wipLimit : input.wipLimit,
		};

		await sql.begin(async (tx) => {
			if (next.group !== state.group) {
				const cycles = (await tx`
					SELECT DISTINCT cycleId FROM issue
					WHERE state = ${state.id} AND cycleId IS NOT NULL
				`) as Pick<tables["issue"], "cycleId">[];
				await freezeCompleted(
					tx,
					cycles.map((row) => row.cycleId),
				);
			}
			await tx`
				UPDATE state SET
					name = ${next.name},
					value = ${utils.toSlug(next.name)},
					color = ${next.color},
					"group" = ${next.group},
					wipLimit = ${next.wipLimit}
				WHERE id = ${state.id}
			`;
			if (input.isDefault) {
				await tx`UPDATE state SET isDefault = CASE WHEN id = ${state.id} THEN 1 ELSE 0 END WHERE projectId = ${state.projectId}`;
			}
			if (next.group !== state.group) await reapplyResolutions(tx, state.id);
		});

		const changes: StateChange[] = (
			["name", "color", "group", "wipLimit"] as const
		).filter((key) => next[key] !== state[key]);
		if (input.isDefault && !state.isDefault) changes.push("isDefault");
		if (changes.length > 0) {
			eventBus.emit({
				...eventBase(caller, project, state.id),
				type: "state.updated",
				payload: {
					projectId: project.id,
					projectName: project.name,
					name: next.name,
					oldName: state.name,
					group: next.group,
					changes,
				},
			});
		}

		return (
			await sql`SELECT * FROM state WHERE id = ${state.id}`
		)[0] as tables["state"];
	});

export const deleteState = base
	.input(v.object({ id: v.string(), moveToStateId: v.string() }))
	.handler(async ({ input, context }) => {
		const { caller, project } = await requireManageableState(
			context.headers,
			input.id,
		);

		// Checked inside the write lock, so a delete running at the same time can't
		// remove the target between the check and the move.
		const { state, target, moved } = await sql.begin(
			"IMMEDIATE",
			async (tx) => {
				const state = (
					await tx`SELECT * FROM state WHERE id = ${input.id}`
				)[0] as tables["state"] | undefined;
				if (!state) throw new ORPCError("NOT_FOUND");
				if (state.isDefault) {
					throw new ORPCError("BAD_REQUEST", {
						message: "Choose another default state before deleting this one",
					});
				}

				const target = (
					await tx`SELECT id, name FROM state WHERE id = ${input.moveToStateId} AND projectId = ${state.projectId}`
				)[0] as Pick<tables["state"], "id" | "name"> | undefined;
				if (!target || target.id === state.id) {
					throw new ORPCError("BAD_REQUEST", {
						message: "Choose another state in this project for its work items",
					});
				}

				// Its items may change group, so the ended cycles they're in are
				// frozen first, as when a state's group changes.
				const cycles = (await tx`
					SELECT DISTINCT cycleId FROM issue
					WHERE state = ${state.id} AND cycleId IS NOT NULL
				`) as Pick<tables["issue"], "cycleId">[];
				await freezeCompleted(
					tx,
					cycles.map((row) => row.cycleId),
				);

				// The target's required fields don't stop the delete: the admin is
				// reshaping the board, not moving work on. They apply to each item's
				// next move.
				const moved = (await tx`
				UPDATE issue SET
					state = ${target.id},
					updatedAt = ${Date.now()},
					updatedBy = ${caller.userId}
				WHERE state = ${state.id}
				RETURNING id, title, deletedAt
			`) as Pick<tables["issue"], "id" | "title" | "deletedAt">[];
				await tx`DELETE FROM state WHERE id = ${state.id}`;
				// Items in the trash move too, so they can come back, but only items
				// on the board are announced.
				return {
					state,
					target,
					moved: moved.filter((item) => item.deletedAt === null),
				};
			},
		);

		for (const item of moved) {
			eventBus.emit({
				type: "issue.status_changed",
				entityId: item.id,
				workspaceId: project.workspaceId,
				actorId: caller.userId,
				payload: {
					projectId: project.id,
					title: item.title,
					field: "status",
					oldValue: state.id,
					newValue: target.id,
					oldName: state.name,
					newName: target.name,
				},
			});
		}

		eventBus.emit({
			...eventBase(caller, project, state.id),
			type: "state.deleted",
			payload: {
				projectId: project.id,
				projectName: project.name,
				name: state.name,
				group: state.group,
				movedToName: target.name,
			},
		});

		return { id: state.id };
	});

export const reorderStates = base
	.input(v.object({ projectId: v.string(), stateIds: v.array(v.string()) }))
	.handler(async ({ input, context }) => {
		const { caller, project } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:update",
		);

		// The list is checked under the write lock, so a state another process adds
		// or deletes meanwhile can't be left out of the new order.
		const reordered = await sql.begin("IMMEDIATE", async (tx) => {
			const existing = (await tx`
				SELECT id FROM state WHERE projectId = ${input.projectId} ORDER BY position
			`) as { id: string }[];
			const sameStates =
				existing.length === input.stateIds.length &&
				new Set(input.stateIds).size === existing.length &&
				existing.every((state) => input.stateIds.includes(state.id));
			if (!sameStates) {
				throw new ORPCError("BAD_REQUEST", {
					message: "The order must list every state in the project once",
				});
			}

			if (existing.every((state, i) => state.id === input.stateIds[i])) {
				return false;
			}

			for (const [position, id] of input.stateIds.entries()) {
				await tx`UPDATE state SET position = ${position} WHERE id = ${id}`;
			}
			return true;
		});
		if (!reordered) return { success: true };

		eventBus.emit({
			...eventBase(caller, project, project.id),
			type: "state.reordered",
			payload: { projectId: project.id, projectName: project.name },
		});

		return { success: true };
	});
