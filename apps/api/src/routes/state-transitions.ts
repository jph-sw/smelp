import { ORPCError } from "@orpc/server";
import { DB } from "@smelp/db";
import * as v from "valibot";
import { requireProjectPermission } from "../lib/access";
import { transitionsOf } from "../lib/workflow-transitions";
import { base } from "../orpc";

const sql = new DB().sqlite;

const Transition = v.object({
	from: v.pipe(v.string(), v.minLength(1)),
	to: v.pipe(v.string(), v.minLength(1)),
});

// The moves between states the project allows. Empty means every move is allowed.
export const findStateTransitions = base
	.input(v.object({ projectId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:read",
			{ public: true },
		);
		return transitionsOf(input.projectId);
	});

// Replaces the project's allowed moves. An empty list lifts the restriction,
// so every move is allowed again.
export const setStateTransitions = base
	.input(
		v.object({
			projectId: v.string(),
			transitions: v.pipe(v.array(Transition), v.maxLength(10_000)),
		}),
	)
	.handler(async ({ input, context }) => {
		await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:update",
		);
		const pairs = new Map(
			input.transitions
				.filter(({ from, to }) => from !== to)
				.map((pair) => [`${pair.from}\u0000${pair.to}`, pair]),
		);
		const stateIds = [
			...new Set([...pairs.values()].flatMap(({ from, to }) => [from, to])),
		];

		return sql.begin("IMMEDIATE", async (tx) => {
			if (stateIds.length > 0) {
				const found = await tx`
					SELECT id FROM state WHERE projectId = ${input.projectId} AND id IN ${tx(stateIds)}
				`;
				if (found.length !== stateIds.length) {
					throw new ORPCError("BAD_REQUEST", {
						message: "Every state must belong to the project",
					});
				}
			}
			await tx`DELETE FROM state_transition WHERE projectId = ${input.projectId}`;
			const rows = [...pairs.values()].map(({ from, to }) => ({
				projectId: input.projectId,
				fromStateId: from,
				toStateId: to,
			}));
			if (rows.length > 0) await tx`INSERT INTO state_transition ${tx(rows)}`;
			return transitionsOf(input.projectId, tx);
		});
	});
