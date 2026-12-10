import { ORPCError } from "@orpc/server";
import { DB, DEFAULTS, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import type { SQL } from "bun";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { freezeCompleted } from "../lib/cycle-snapshot";
import { displayNameOf } from "../lib/names";
import { watch } from "../lib/watchers";
import { leaveState } from "../lib/workflow-approval";
import { requireMayMoveInto } from "../lib/workflow-move-permission";
import { requireFieldsToEnterBulk } from "../lib/workflow-required-fields";
import { requireMoveAllowed } from "../lib/workflow-transitions";
import { base } from "../orpc";

const sql = new DB().sqlite;

export const MAX_BULK_ITEMS = 1000;
const MAX_LABELS_PER_ITEM = 50;

// An empty id would be stored as-is and skip the checks that guard real ones.
const NonEmpty = v.pipe(v.string(), v.minLength(1));
const Ids = v.pipe(
	v.array(NonEmpty),
	v.minLength(1),
	v.maxLength(MAX_BULK_ITEMS, `Change at most ${MAX_BULK_ITEMS} items at once`),
);
const LabelIds = v.optional(
	v.pipe(v.array(NonEmpty), v.maxLength(MAX_LABELS_PER_ITEM)),
);

type Issue = tables["issue"];
type Field =
	| "state"
	| "priority"
	| "assignee"
	| "cycleId"
	| "moduleId"
	| "resolutionId";
const FIELDS: Field[] = [
	"state",
	"priority",
	"assignee",
	"cycleId",
	"moduleId",
	"resolutionId",
];

const refuse = (message: string) => new ORPCError("BAD_REQUEST", { message });

// Every item must be in the project the caller has write access to, so one
// permission check covers them all.
async function itemsInProject(db: SQL, ids: string[], projectId: string) {
	const items = (await db`
		SELECT * FROM issue
		WHERE id IN ${db(ids)} AND projectId = ${projectId} AND deletedAt IS NULL
	`) as Issue[];
	if (items.length !== ids.length) {
		throw new ORPCError("NOT_FOUND", {
			message: "Some of these work items aren't in this project anymore",
		});
	}
	return items;
}

// A chosen resolution is one of the project's, for items that end up closed.
// Written with the state, the triggers then keep it rather than the default.
async function requireResolutionFits(
	db: SQL,
	projectId: string,
	resolutionId: string,
	stateIds: string[],
) {
	const found = await db`
		SELECT id FROM resolution WHERE id = ${resolutionId} AND projectId = ${projectId}
	`;
	if (found.length === 0) {
		throw refuse("The resolution must be one of this project's resolutions");
	}
	const open = await db`
		SELECT id FROM state
		WHERE id IN ${db([...new Set(stateIds)])}
			AND "group" NOT IN ('completed', 'cancelled')
	`;
	if (open.length > 0) {
		throw refuse("Only a completed or cancelled work item has a resolution");
	}
}

type Named = "state" | "cycle" | "module" | "label";

function selectNames(table: Named, ids: string[]) {
	switch (table) {
		case "state":
			return sql`SELECT id, name FROM state WHERE id IN ${sql(ids)}`;
		case "cycle":
			return sql`SELECT id, name FROM cycle WHERE id IN ${sql(ids)}`;
		case "module":
			return sql`SELECT id, name FROM module WHERE id IN ${sql(ids)}`;
		case "label":
			return sql`SELECT id, name FROM label WHERE id IN ${sql(ids)}`;
	}
}

// Read after the write, which can't have removed any of them: the log names
// what was validated.
async function namesById(table: Named, ids: (string | null)[]) {
	const wanted = [...new Set(ids.filter((id) => id !== null))];
	if (wanted.length === 0) return new Map<string, string>();
	const rows = (await selectNames(table, wanted)) as {
		id: string;
		name: string;
	}[];
	return new Map(rows.map((row) => [row.id, row.name]));
}

// Changes many items of one project in one transaction: one permission check, a
// handful of statements however many items there are, so the write lock is
// held about as long as for a single edit. Each changed item logs each change,
// like an edit on its own page would.
export const bulkUpdateIssues = base
	.input(
		v.object({
			projectId: NonEmpty,
			ids: Ids,
			state: v.optional(NonEmpty),
			priority: v.optional(v.picklist(DEFAULTS.ISSUE_PRIORITIES)),
			assignee: v.optional(v.nullable(NonEmpty)),
			cycleId: v.optional(v.nullable(NonEmpty)),
			moduleId: v.optional(v.nullable(NonEmpty)),
			// Why the items were closed. Each must end up completed or cancelled.
			resolutionId: v.optional(NonEmpty),
			addLabelIds: LabelIds,
			removeLabelIds: LabelIds,
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		const { project, access } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"content:write",
		);

		const ids = [...new Set(input.ids)];
		const addLabels = [...new Set(input.addLabelIds ?? [])];
		const removeLabels = [...new Set(input.removeLabelIds ?? [])];
		const setFields = FIELDS.filter((field) => input[field] !== undefined);
		if (
			setFields.length === 0 &&
			addLabels.length === 0 &&
			removeLabels.length === 0
		) {
			throw refuse("Say what to change");
		}
		if (addLabels.some((id) => removeLabels.includes(id))) {
			throw refuse("A label can't be added and removed at once");
		}

		const result = await sql.begin("IMMEDIATE", async (tx) => {
			const items = await itemsInProject(tx, ids, project.id);

			// Checked inside the write lock, so nothing can be deleted or moved out
			// of the project between the check and the write.
			if (
				input.state !== undefined &&
				(
					await tx`SELECT id FROM state WHERE id = ${input.state} AND projectId = ${project.id}`
				).length === 0
			) {
				throw refuse("This state doesn't belong to the project");
			}
			if (input.state !== undefined) {
				// One check per state the items are in, however many items there are.
				const byState = new Map(items.map((item) => [item.state, item.id]));
				for (const [from, key] of byState) {
					await requireMoveAllowed(tx, project.id, from, input.state, key);
				}
				const moving = items.filter((item) => item.state !== input.state);
				if (moving.length > 0) {
					await requireMayMoveInto(tx, {
						access,
						userId: caller.userId,
						stateId: input.state,
						assignees: moving.map((item) =>
							input.assignee === undefined ? item.assignee : input.assignee,
						),
					});
				}
			}
			if (input.resolutionId !== undefined) {
				await requireResolutionFits(
					tx,
					project.id,
					input.resolutionId,
					items.map((item) => input.state ?? item.state),
				);
			}
			if (
				input.cycleId &&
				(
					await tx`SELECT id FROM cycle WHERE id = ${input.cycleId} AND projectId = ${project.id}`
				).length === 0
			) {
				throw refuse("The cycle must be in the same project");
			}
			if (
				input.moduleId &&
				(
					await tx`SELECT id FROM module WHERE id = ${input.moduleId} AND projectId = ${project.id}`
				).length === 0
			) {
				throw refuse("The module must belong to this project");
			}
			if (input.assignee) {
				const member = await tx`
					SELECT id FROM auth_space_member
					WHERE spaceId = ${project.spaceId} AND userId = ${input.assignee}
				`;
				if (member.length === 0) {
					throw refuse("Work items can only be assigned to project members");
				}
			}
			const labelIds = [...addLabels, ...removeLabels];
			if (labelIds.length > 0) {
				const found = await tx`
					SELECT id FROM label WHERE id IN ${tx(labelIds)} AND projectId = ${project.id}
				`;
				if (found.length !== labelIds.length) {
					throw refuse("Labels must belong to the work item's project");
				}
			}

			const links = (
				labelIds.length > 0
					? await tx`
						SELECT issueId, labelId FROM issue_label
						WHERE issueId IN ${tx(ids)} AND labelId IN ${tx(labelIds)}
					`
					: []
			) as tables["issue_label"][];
			const has = new Set(links.map((l) => `${l.issueId}\u0000${l.labelId}`));
			const added: tables["issue_label"][] = [];
			const removed: tables["issue_label"][] = [];
			for (const item of items) {
				for (const labelId of addLabels) {
					if (!has.has(`${item.id}\u0000${labelId}`)) {
						added.push({ issueId: item.id, labelId });
					}
				}
				for (const labelId of removeLabels) {
					if (has.has(`${item.id}\u0000${labelId}`)) {
						removed.push({ issueId: item.id, labelId });
					}
				}
			}

			const changes = items.map((item) => ({
				item,
				fields: setFields.filter((field) => item[field] !== input[field]),
			}));
			const changedIds = new Set([
				...changes.filter((c) => c.fields.length > 0).map((c) => c.item.id),
				...added.map((link) => link.issueId),
				...removed.map((link) => link.issueId),
			]);
			if (changedIds.size === 0) return { changes, added, removed };

			if (added.length > 0) {
				const adding = new Map<string, number>();
				for (const { issueId } of added) {
					adding.set(issueId, (adding.get(issueId) ?? 0) + 1);
				}
				const counts = (await tx`
					SELECT issueId, COUNT(*) AS n FROM issue_label
					WHERE issueId IN ${tx([...adding.keys()])}
					GROUP BY issueId
				`) as { issueId: string; n: number }[];
				const had = new Map(counts.map((row) => [row.issueId, row.n]));
				if (
					[...adding].some(
						([issueId, n]) => (had.get(issueId) ?? 0) + n > MAX_LABELS_PER_ITEM,
					)
				) {
					throw refuse(
						`A work item can have at most ${MAX_LABELS_PER_ITEM} labels`,
					);
				}
			}

			if (input.state !== undefined) {
				await requireFieldsToEnterBulk(tx, input.state, input, items, {
					added,
					removed,
				});
			}

			for (const { item, fields } of changes) {
				if (input.state !== undefined && fields.includes("state")) {
					await leaveState(tx, item, input.state);
				}
			}

			if (input.state !== undefined || input.cycleId !== undefined) {
				await freezeCompleted(
					tx,
					items.map((item) => item.cycleId),
				);
			}

			const set = (field: Field) => (input[field] !== undefined ? 1 : 0);
			await tx`
				UPDATE issue SET
					state = CASE WHEN ${set("state")} = 1 THEN ${input.state ?? null} ELSE state END,
					priority = CASE WHEN ${set("priority")} = 1 THEN ${input.priority ?? null} ELSE priority END,
					assignee = CASE WHEN ${set("assignee")} = 1 THEN ${input.assignee ?? null} ELSE assignee END,
					cycleId = CASE WHEN ${set("cycleId")} = 1 THEN ${input.cycleId ?? null} ELSE cycleId END,
					moduleId = CASE WHEN ${set("moduleId")} = 1 THEN ${input.moduleId ?? null} ELSE moduleId END,
					resolutionId = CASE WHEN ${set("resolutionId")} = 1 THEN ${input.resolutionId ?? null} ELSE resolutionId END,
					updatedAt = ${Date.now()},
					updatedBy = ${caller.userId}
				WHERE id IN ${tx([...changedIds])}
			`;
			if (added.length > 0) await tx`INSERT INTO issue_label ${tx(added)}`;
			for (const labelId of removeLabels) {
				const from = removed
					.filter((link) => link.labelId === labelId)
					.map((link) => link.issueId);
				if (from.length === 0) continue;
				await tx`
					DELETE FROM issue_label
					WHERE labelId = ${labelId} AND issueId IN ${tx(from)}
				`;
			}
			return { changes, added, removed };
		});

		await logChanges(input, caller.userId, result);

		return {
			updated: new Set([
				...result.changes
					.filter((c) => c.fields.length > 0)
					.map((c) => c.item.id),
				...result.added.map((link) => link.issueId),
				...result.removed.map((link) => link.issueId),
			]).size,
		};
	});

async function logChanges(
	input: Partial<Record<Field, string | null>>,
	actorId: string,
	{
		changes,
		added,
		removed,
	}: {
		changes: { item: Issue; fields: Field[] }[];
		added: tables["issue_label"][];
		removed: tables["issue_label"][];
	},
) {
	const items = changes.map((c) => c.item);
	const [states, cycles, modules, labels] = await Promise.all([
		namesById("state", [input.state ?? null, ...items.map((i) => i.state)]),
		namesById("cycle", [input.cycleId ?? null, ...items.map((i) => i.cycleId)]),
		namesById("module", [
			input.moduleId ?? null,
			...items.map((i) => i.moduleId),
		]),
		namesById(
			"label",
			[...added, ...removed].map((l) => l.labelId),
		),
	]);
	const people = new Map<string | null, string | null>();
	const personName = async (userId: string | null) => {
		if (!people.has(userId)) people.set(userId, await displayNameOf(userId));
		return people.get(userId) ?? null;
	};

	for (const { item, fields } of changes) {
		const event = {
			entityId: item.id,
			workspaceId: item.workspaceId,
			actorId,
		};
		const ref = { projectId: item.projectId, title: item.title };
		for (const field of fields) {
			const oldValue = item[field];
			const newValue = input[field] ?? null;
			if (field === "state" && newValue) {
				eventBus.emit({
					...event,
					type: "issue.status_changed",
					payload: {
						...ref,
						field: "status",
						oldValue: item.state,
						newValue,
						oldName: states.get(item.state) ?? null,
						newName: states.get(newValue) ?? null,
					},
				});
			} else if (field === "assignee") {
				await watch(item.id, [newValue]);
				eventBus.emit({
					...event,
					type: "issue.assigned",
					payload: {
						...ref,
						field: "assignee",
						oldValue,
						newValue,
						oldName: await personName(oldValue),
						newName: await personName(newValue),
					},
				});
			} else if (field === "priority") {
				eventBus.emit({
					...event,
					type: "issue.updated",
					payload: { ...ref, field: "priority", oldValue, newValue },
				});
			} else if (field === "cycleId") {
				eventBus.emit({
					...event,
					type: "issue.updated",
					payload: {
						...ref,
						field: "cycle",
						oldValue: oldValue ? (cycles.get(oldValue) ?? null) : null,
						newValue: newValue ? (cycles.get(newValue) ?? null) : null,
						oldCycleId: oldValue,
						newCycleId: newValue,
					},
				});
			} else if (field === "moduleId") {
				eventBus.emit({
					...event,
					type: "issue.updated",
					payload: {
						...ref,
						field: "module",
						oldValue: oldValue ? (modules.get(oldValue) ?? null) : null,
						newValue: newValue ? (modules.get(newValue) ?? null) : null,
					},
				});
			}
		}
	}

	const itemById = new Map(items.map((item) => [item.id, item]));
	for (const [links, type] of [
		[added, "issue.label_added"],
		[removed, "issue.label_removed"],
	] as const) {
		for (const { issueId, labelId } of links) {
			const item = itemById.get(issueId) as Issue;
			const name = labels.get(labelId) ?? null;
			eventBus.emit({
				type,
				entityId: item.id,
				workspaceId: item.workspaceId,
				actorId,
				payload: {
					projectId: item.projectId,
					title: item.title,
					field: "label",
					oldValue: type === "issue.label_removed" ? name : null,
					newValue: type === "issue.label_added" ? name : null,
				},
			});
		}
	}
}

// Moves many items of one project to the trash in one transaction. Sub-items of a deleted
// item that aren't deleted with it stay, as top-level items.
export const bulkDeleteIssues = base
	.input(v.object({ projectId: NonEmpty, ids: Ids }))
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		const { project } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"content:write",
		);
		const ids = [...new Set(input.ids)];

		// The items go to the trash with their comments, links and files, so they
		// can be restored.
		const { items, detached } = await sql.begin("IMMEDIATE", async (tx) => {
			const items = await itemsInProject(tx, ids, project.id);
			await freezeCompleted(
				tx,
				items.map((item) => item.cycleId),
			);
			const detached = (await tx`
				SELECT id, title, parentId FROM issue
				WHERE parentId IN ${tx(ids)} AND id NOT IN ${tx(ids)}
					AND deletedAt IS NULL
			`) as Pick<Issue, "id" | "title" | "parentId">[];
			const now = Date.now();
			await tx`
				UPDATE issue SET
					parentId = NULL,
					updatedAt = ${now},
					updatedBy = ${caller.userId}
				WHERE parentId IN ${tx(ids)} AND id NOT IN ${tx(ids)}
			`;
			await tx`
				UPDATE issue SET deletedAt = ${now}, deletedBy = ${caller.userId}
				WHERE id IN ${tx(ids)}
			`;
			return { items, detached };
		});

		for (const child of detached) {
			eventBus.emit({
				type: "issue.updated",
				entityId: child.id,
				workspaceId: project.workspaceId,
				actorId: caller.userId,
				payload: {
					projectId: project.id,
					title: child.title,
					field: "parent",
					oldValue: child.parentId,
					newValue: null,
				},
			});
		}
		for (const item of items) {
			eventBus.emit({
				type: "issue.deleted",
				entityId: item.id,
				workspaceId: item.workspaceId,
				actorId: caller.userId,
				payload: { title: item.title, projectId: item.projectId },
			});
		}

		return { deleted: items.length };
	});
