import { type AutomationRelationCondition, DB, type tables } from "@smelp/db";
import type { DomainEvent } from "@smelp/events";
import { readableProjectIds } from "../access";
import type { Fired } from "../automation";

const sql = new DB().sqlite;

// As on the item's page, a cancelled item counts as done.
const DONE_GROUPS = ["completed", "cancelled"];

async function groupOf(stateId: string) {
	const [state] = (await sql`
		SELECT "group" FROM state WHERE id = ${stateId}
	`) as Pick<tables["state"], "group">[];
	return state?.group ?? null;
}

const isDone = (group: string | null) =>
	group !== null && DONE_GROUPS.includes(group);

/**
 * The triggers a state change fires on other items: sub_item_state_changed on
 * the item's parent, and blocker_completed on each item it blocks once it's
 * done. Each fires in the project of the item it fires on.
 */
export async function firedOnRelated(event: DomainEvent): Promise<Fired[]> {
	if (event.type !== "issue.status_changed") return [];
	const chain = "automation" in event.payload ? event.payload.automation : null;
	const { oldValue, newValue } = event.payload;
	const starts: Fired[] = [];

	const [changed] = (await sql`
		SELECT child.parentId, parent.projectId AS parentProjectId
		FROM issue child
		LEFT JOIN issue parent
			ON parent.id = child.parentId AND parent.deletedAt IS NULL
		WHERE child.id = ${event.entityId}
	`) as { parentId: string | null; parentProjectId: string | null }[];
	if (changed?.parentId && changed.parentProjectId) {
		starts.push({
			type: "sub_item_state_changed",
			issueId: changed.parentId,
			projectId: changed.parentProjectId,
			fits: async (trigger) =>
				trigger.type === "sub_item_state_changed" &&
				(!trigger.toStateId || trigger.toStateId === newValue),
			chain,
		});
	}

	if (isDone(await groupOf(newValue)) && !isDone(await groupOf(oldValue))) {
		const blocked = (await sql`
			SELECT issue.id, issue.projectId
			FROM issue_relation relation
			JOIN issue ON issue.id = relation.targetId
			WHERE relation.sourceId = ${event.entityId}
				AND relation.type = 'blocks'
				AND issue.deletedAt IS NULL
			ORDER BY issue.id
		`) as Pick<tables["issue"], "id" | "projectId">[];
		for (const item of blocked) {
			starts.push({
				type: "blocker_completed",
				issueId: item.id,
				projectId: item.projectId,
				fits: async (trigger) => trigger.type === "blocker_completed",
				chain,
			});
		}
	}
	return starts;
}

/** How many of the item's sub-items there are, and how many are done or started. */
async function subItemCounts(issueId: string) {
	const [row] = (await sql`
		SELECT
			COUNT(*) AS total,
			TOTAL(state."group" IN ('completed', 'cancelled')) AS done,
			TOTAL(state."group" = 'started') AS started
		FROM issue child
		JOIN state ON state.id = child.state
		WHERE child.parentId = ${issueId} AND child.deletedAt IS NULL
	`) as { total: number; done: number; started: number }[];
	return row ?? { total: 0, done: 0, started: 0 };
}

/**
 * Whether the item has a blocker that isn't done. Blockers can sit in other
 * projects, so only those the rule's creator can read count, and a rule never
 * learns more than the person who wrote it.
 */
async function hasOpenBlocker(issueId: string, createdBy: string | null) {
	if (createdBy === null) return false;
	const blockers = (await sql`
		SELECT DISTINCT issue.projectId
		FROM issue_relation relation
		JOIN issue ON issue.id = relation.sourceId
		JOIN state ON state.id = issue.state
		WHERE relation.targetId = ${issueId}
			AND relation.type = 'blocks'
			AND issue.deletedAt IS NULL
			AND state."group" NOT IN ('completed', 'cancelled')
	`) as Pick<tables["issue"], "projectId">[];
	const readable = await readableProjectIds(
		{ kind: "user", userId: createdBy },
		blockers.map((row) => row.projectId),
	);
	return readable.size > 0;
}

/** Whether every relation condition holds for the item. */
export async function relationConditionsHold(
	conditions: AutomationRelationCondition[] | undefined,
	issueId: string,
	createdBy: string | null,
) {
	if (!conditions || conditions.length === 0) return true;
	let counts: Awaited<ReturnType<typeof subItemCounts>> | undefined;
	let blocked: boolean | undefined;
	for (const condition of conditions) {
		switch (condition.type) {
			case "all_sub_items_completed":
				counts ??= await subItemCounts(issueId);
				if (counts.total === 0 || counts.done < counts.total) return false;
				break;
			case "any_sub_item_started":
				counts ??= await subItemCounts(issueId);
				if (counts.started === 0) return false;
				break;
			case "has_open_blocker":
				blocked ??= await hasOpenBlocker(issueId, createdBy);
				if (!blocked) return false;
				break;
			case "no_open_blocker":
				blocked ??= await hasOpenBlocker(issueId, createdBy);
				if (blocked) return false;
				break;
		}
	}
	return true;
}
