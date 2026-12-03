import { DB, type tables } from "@smelp/db";

const sql = new DB().sqlite;

/**
 * The group of every state a project's history can name: its states now, and
 * deleted ones as their deletion log recorded them.
 */
export async function stateGroupsOf(
	projectId: string,
): Promise<Map<string, string>> {
	const states = (await sql`
		SELECT id, "group" FROM state WHERE projectId = ${projectId}
		UNION ALL
		SELECT entityId, json_extract(metadata, '$.group') FROM activity_logs
		WHERE entityType = 'state'
			AND action = 'state.deleted'
			AND json_extract(metadata, '$.projectId') = ${projectId}
			AND json_type(metadata, '$.group') = 'text'
	`) as Pick<tables["state"], "id" | "group">[];
	return new Map(states.map((state) => [state.id, state.group]));
}
