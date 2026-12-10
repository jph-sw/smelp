import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { requireProjectPermission } from "../lib/access";
import { withMoverIds } from "../lib/workflow-move-permission";
import { base } from "../orpc";

const sql = new DB().sqlite;

export const findStates = base
	.input(v.object({ projectId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:read",
			{
				public: true,
			},
		);

		const states =
			(await sql`SELECT * FROM state WHERE projectId = ${input.projectId} ORDER BY position, rowid`) as tables["state"][];

		return withMoverIds(states);
	});
