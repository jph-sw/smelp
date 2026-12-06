import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { readableProjectIds } from "../access";
import type { GadgetContext } from "./types";

const sql = new DB().sqlite;

export const ProjectId = v.pipe(v.string(), v.minLength(1), v.maxLength(100));

/**
 * What a gadget answers when its project or cycle isn't there for this viewer.
 * A shared dashboard can point at a private project, so this is an ordinary
 * answer, not an error, and the message doesn't say whether the thing exists.
 */
export const unavailable = (message: string) => ({
	available: false as const,
	message,
});

export const PROJECT_UNAVAILABLE =
	"This project isn't available to you. It may be private or gone.";

/** The projects of the viewer's workspace that the viewer can read, in the order asked. */
export async function readableProjects(
	{ userId, workspace }: GadgetContext,
	projectIds: string[],
): Promise<tables["project"][]> {
	const readable = await readableProjectIds(
		userId === null ? { kind: "anonymous" } : { kind: "user", userId },
		projectIds,
	);
	if (readable.size === 0) return [];
	const rows = (await sql`
		SELECT * FROM project
		WHERE id IN ${sql([...readable])} AND workspaceId = ${workspace.id}
	`) as tables["project"][];
	const byId = new Map(rows.map((row) => [row.id, row]));
	return projectIds.flatMap((id) => byId.get(id) ?? []);
}

export const projectRef = (project: tables["project"]) => ({
	id: project.id,
	name: project.name,
});
