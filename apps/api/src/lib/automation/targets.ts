import { type AutomationTarget, DB } from "@smelp/db";

const sql = new DB().sqlite;

type Row = { id: string; projectId: string };

async function rowsFor(
	target: Exclude<AutomationTarget, "item">,
	item: { id: string; parentId: string | null },
): Promise<Row[]> {
	switch (target) {
		case "parent":
			if (item.parentId === null) return [];
			return (await sql`
				SELECT id, projectId FROM issue
				WHERE id = ${item.parentId} AND deletedAt IS NULL
			`) as Row[];
		case "sub_items":
			return (await sql`
				SELECT id, projectId FROM issue
				WHERE parentId = ${item.id} AND deletedAt IS NULL
				ORDER BY rank, id
			`) as Row[];
		case "blocked_items":
			return (await sql`
				SELECT issue.id, issue.projectId
				FROM issue_relation relation
				JOIN issue ON issue.id = relation.targetId
				WHERE relation.sourceId = ${item.id}
					AND relation.type = 'blocks'
					AND issue.deletedAt IS NULL
				ORDER BY issue.id
			`) as Row[];
	}
}

/**
 * The ids of the items an action changes. Items in another project than the
 * rule's are left out, and the note says how many, without their keys, which
 * the project's admins may not be allowed to read.
 */
export async function targetsOf(
	target: AutomationTarget | undefined,
	item: { id: string; parentId: string | null },
	projectId: string,
): Promise<{ ids: string[]; note: string | null }> {
	if (target === undefined || target === "item") {
		return { ids: [item.id], note: null };
	}
	const rows = await rowsFor(target, item);
	const ids = rows
		.filter((row) => row.projectId === projectId)
		.map((row) => row.id);
	const outside = rows.length - ids.length;
	const note =
		outside === 0
			? null
			: `Skipped ${outside === 1 ? "1 item" : `${outside} items`} in another project: a rule only changes its own project's items.`;
	return { ids, note };
}
