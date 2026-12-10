import { ORPCError } from "@orpc/server";
import { DB, DEFAULTS, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { withMoverIds } from "../lib/workflow-move-permission";
import { base } from "../orpc";

const sql = new DB().sqlite;

// Sets who may move work items into a state. The people named only count when
// movableBy is "members"; for any other setting the list is cleared.
export const setStateMovableBy = base
	.input(
		v.object({
			id: v.string(),
			movableBy: v.picklist(DEFAULTS.STATE_MOVABLE_BY),
			userIds: v.optional(
				v.pipe(v.array(v.pipe(v.string(), v.minLength(1))), v.maxLength(100)),
				[],
			),
		}),
	)
	.handler(async ({ input, context }) => {
		await requireUser(context.headers);
		const found = (
			await sql`SELECT projectId FROM state WHERE id = ${input.id}`
		)[0] as Pick<tables["state"], "projectId"> | undefined;
		if (!found) throw new ORPCError("NOT_FOUND");
		const { project } = await requireProjectPermission(
			context.headers,
			found.projectId,
			"space:update",
		);

		const userIds =
			input.movableBy === "members" ? [...new Set(input.userIds)] : [];

		await sql.begin("IMMEDIATE", async (tx) => {
			if (userIds.length > 0) {
				const members = await tx`
					SELECT userId FROM auth_space_member
					WHERE spaceId = ${project.spaceId} AND userId IN ${tx(userIds)}
				`;
				if (members.length !== userIds.length) {
					throw new ORPCError("BAD_REQUEST", {
						message: "Only project members can be named",
					});
				}
			}
			await tx`UPDATE state SET movableBy = ${input.movableBy} WHERE id = ${input.id}`;
			await tx`DELETE FROM state_mover WHERE stateId = ${input.id}`;
			if (userIds.length > 0) {
				await tx`INSERT INTO state_mover ${tx(
					userIds.map((userId) => ({ stateId: input.id, userId })),
				)}`;
			}
		});

		const state = (
			await sql`SELECT * FROM state WHERE id = ${input.id}`
		)[0] as tables["state"];
		const [withMovers] = await withMoverIds([state]);
		return withMovers as tables["state"] & { moverIds: string[] };
	});
