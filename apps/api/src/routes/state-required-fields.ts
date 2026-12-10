import { ORPCError } from "@orpc/server";
import { DB, DEFAULTS, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import * as v from "valibot";
import { requireProjectPermission } from "../lib/access";
import { parseRequiredFields } from "../lib/workflow-required-fields";
import { base } from "../orpc";

const sql = new DB().sqlite;

// Sets what a work item must have before it can enter the state. An empty list
// asks for nothing, which is how every state starts. States are read with the
// list as stored JSON, like the rest of the row.
export const setStateRequiredFields = base
	.input(
		v.object({
			id: v.string(),
			requiredFields: v.pipe(
				v.array(v.picklist(DEFAULTS.REQUIRED_FIELDS)),
				v.maxLength(DEFAULTS.REQUIRED_FIELDS.length * 2),
			),
		}),
	)
	.handler(async ({ input, context }) => {
		const state = (await sql`SELECT * FROM state WHERE id = ${input.id}`)[0] as
			| tables["state"]
			| undefined;
		if (!state) throw new ORPCError("NOT_FOUND");
		const { caller, project } = await requireProjectPermission(
			context.headers,
			state.projectId,
			"space:update",
		);

		const before = parseRequiredFields(state.requiredFields);
		const next = parseRequiredFields(JSON.stringify(input.requiredFields));
		if (next.join() !== before.join()) {
			await sql`
				UPDATE state SET requiredFields = ${JSON.stringify(next)}
				WHERE id = ${state.id}
			`;
			eventBus.emit({
				workspaceId: project.workspaceId,
				actorId: caller.userId,
				entityId: state.id,
				type: "state.updated",
				payload: {
					projectId: project.id,
					projectName: project.name,
					name: state.name,
					oldName: state.name,
					group: state.group,
					changes: ["requiredFields"],
				},
			});
		}

		return { ...state, requiredFields: JSON.stringify(next) };
	});
