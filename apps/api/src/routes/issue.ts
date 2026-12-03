import { ORPCError } from "@orpc/server";
import { DB, DEFAULTS, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import { SQL } from "bun";
import * as v from "valibot";
import {
	requireIssueRead,
	requireProjectPermission,
	requireUser,
} from "../lib/access";
import {
	attachmentKeysOfIssue,
	removeAttachmentFiles,
} from "../lib/attachments";
import { freezeCompleted } from "../lib/cycle-snapshot";
import { Day } from "../lib/day";
import { Estimate, pointsText } from "../lib/estimate";
import { currentIssueId } from "../lib/issue-redirect";
import { labelIdsOfIssue } from "../lib/labels";
import { displayNameOf } from "../lib/names";
import {
	moveRank,
	type Placement,
	rankAtEnd,
	requireValidPlacement,
} from "../lib/rank";
import { watch } from "../lib/watchers";
import { base } from "../orpc";

const sql = new DB().sqlite;

async function requireStateInProject(stateId: string, projectId: string) {
	const state = (
		await sql`SELECT id FROM state WHERE id = ${stateId} AND projectId = ${projectId}`
	)[0];
	if (!state) {
		throw new ORPCError("BAD_REQUEST", {
			message: "This state doesn't belong to the project",
		});
	}
}

async function stateName(stateId: string) {
	const state = (await sql`SELECT name FROM state WHERE id = ${stateId}`)[0] as
		| Pick<tables["state"], "name">
		| undefined;
	return state?.name ?? null;
}

async function requireCycleInProject(cycleId: string, projectId: string) {
	const cycle = (
		await sql`SELECT id FROM cycle WHERE id = ${cycleId} AND projectId = ${projectId}`
	)[0];
	if (!cycle) {
		throw new ORPCError("BAD_REQUEST", {
			message: "The cycle must be in the same project",
		});
	}
}

async function cycleName(cycleId: string | null) {
	if (!cycleId) return null;
	const cycle = (await sql`SELECT name FROM cycle WHERE id = ${cycleId}`)[0] as
		| Pick<tables["cycle"], "name">
		| undefined;
	return cycle?.name ?? null;
}

// A parent must be in the same project, and an item can't sit below itself.
async function requireValidParent(
	parentId: string,
	projectId: string,
	itemId?: string,
) {
	if (parentId === itemId) {
		throw new ORPCError("BAD_REQUEST", {
			message: "A work item can't be its own parent",
		});
	}
	const parent = (
		await sql`SELECT id, projectId, parentId FROM issue WHERE id = ${parentId}`
	)[0] as Pick<tables["issue"], "id" | "projectId" | "parentId"> | undefined;
	if (!parent || parent.projectId !== projectId) {
		throw new ORPCError("BAD_REQUEST", {
			message: "The parent must be a work item in the same project",
		});
	}
	if (!itemId) return;

	// Walk up from the new parent: meeting the item means it would become its own ancestor.
	const seen = new Set<string>([parent.id]);
	let ancestor: string | null = parent.parentId;
	while (ancestor) {
		if (ancestor === itemId) {
			throw new ORPCError("BAD_REQUEST", {
				message: "A work item can't be moved below one of its own sub-items",
			});
		}
		if (seen.has(ancestor)) break;
		seen.add(ancestor);
		const next = (
			await sql`SELECT parentId FROM issue WHERE id = ${ancestor}`
		)[0] as Pick<tables["issue"], "parentId"> | undefined;
		ancestor = next?.parentId ?? null;
	}
}

async function requireModuleInProject(moduleId: string, projectId: string) {
	const found = (
		await sql`SELECT id FROM module WHERE id = ${moduleId} AND projectId = ${projectId}`
	)[0];
	if (!found) {
		throw new ORPCError("BAD_REQUEST", {
			message: "The module must belong to this project",
		});
	}
}

async function moduleName(moduleId: string | null) {
	if (!moduleId) return null;
	const found = (
		await sql`SELECT name FROM module WHERE id = ${moduleId}`
	)[0] as Pick<tables["module"], "name"> | undefined;
	return found?.name ?? null;
}

// An empty id would be stored as-is and skip the checks that guard real ones.
const NonEmpty = v.pipe(v.string(), v.minLength(1));
const Title = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120));
const Description = v.pipe(v.string(), v.maxLength(20_000));
const IssueType = v.picklist(DEFAULTS.ISSUE_TYPES);
const IssuePriority = v.picklist(DEFAULTS.ISSUE_PRIORITIES);

async function requireAssigneeInProject(
	assignee: string,
	project: tables["project"],
) {
	const member = (
		await sql`SELECT id FROM auth_space_member WHERE spaceId = ${project.spaceId} AND userId = ${assignee}`
	)[0];
	if (!member) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Work items can only be assigned to project members",
		});
	}
}

// What a new item starts with besides its title, logged like updates so the
// timeline shows where it began.
async function logInitialFields(
	issue: tables["issue"],
	actorId: string,
	names: { cycle: string | null; module: string | null },
) {
	if (issue.parentId) {
		eventBus.emit({
			type: "issue.updated",
			entityId: issue.id,
			actorId,
			workspaceId: issue.workspaceId,
			payload: {
				title: issue.title,
				projectId: issue.projectId,
				field: "parent",
				oldValue: null,
				newValue: issue.parentId,
			},
		});
	}
	// Logged like an update, so the timeline shows who it was assigned to.
	if (issue.assignee) {
		eventBus.emit({
			type: "issue.assigned",
			entityId: issue.id,
			actorId,
			workspaceId: issue.workspaceId,
			payload: {
				title: issue.title,
				projectId: issue.projectId,
				field: "assignee",
				oldValue: null,
				newValue: issue.assignee,
				oldName: null,
				newName: await displayNameOf(issue.assignee),
			},
		});
	}
	if (issue.cycleId) {
		eventBus.emit({
			type: "issue.updated",
			entityId: issue.id,
			actorId,
			workspaceId: issue.workspaceId,
			payload: {
				title: issue.title,
				projectId: issue.projectId,
				field: "cycle",
				oldValue: null,
				newValue: names.cycle,
				oldCycleId: null,
				newCycleId: issue.cycleId,
			},
		});
	}
	if (issue.moduleId) {
		eventBus.emit({
			type: "issue.updated",
			entityId: issue.id,
			actorId,
			workspaceId: issue.workspaceId,
			payload: {
				title: issue.title,
				projectId: issue.projectId,
				field: "module",
				oldValue: null,
				newValue: names.module,
			},
		});
	}
	if (issue.dueDate) {
		eventBus.emit({
			type: "issue.updated",
			entityId: issue.id,
			actorId,
			workspaceId: issue.workspaceId,
			payload: {
				title: issue.title,
				projectId: issue.projectId,
				field: "dueDate",
				oldValue: null,
				newValue: issue.dueDate,
			},
		});
	}
	if (issue.estimate !== null) {
		eventBus.emit({
			type: "issue.updated",
			entityId: issue.id,
			actorId,
			workspaceId: issue.workspaceId,
			payload: {
				title: issue.title,
				projectId: issue.projectId,
				field: "estimate",
				oldValue: null,
				newValue: pointsText(issue.estimate),
			},
		});
	}
}

export const findIssue = base
	.input(v.object({ issueId: v.string() }))
	.handler(async ({ input, context }) => {
		// An old key of a moved item finds it at its new key.
		const issueId = await currentIssueId(input.issueId);
		await requireIssueRead(context.headers, issueId);

		const issue = (
			await sql`
				SELECT
					issue.*,
					creator.displayName AS createdByName,
					updater.displayName AS updatedByName
				FROM issue
				LEFT JOIN auth_user creator ON creator.id = issue.createdBy
				LEFT JOIN auth_user updater ON updater.id = issue.updatedBy
				WHERE issue.id = ${issueId}
			`
		)[0] as
			| (tables["issue"] & {
					createdByName: string | null;
					updatedByName: string | null;
			  })
			| undefined;
		if (!issue) throw new ORPCError("NOT_FOUND");

		return { ...issue, labelIds: await labelIdsOfIssue(issue.id) };
	});

export const updateIssue = base
	.input(
		v.object({
			id: v.string(),
			state: v.optional(v.string()),
			title: v.optional(Title),
			description: v.optional(Description),
			type: v.optional(IssueType),
			priority: v.optional(IssuePriority),
			assignee: v.optional(v.nullable(NonEmpty)),
			parentId: v.optional(v.nullable(NonEmpty)),
			moduleId: v.optional(v.nullable(NonEmpty)),
			cycleId: v.optional(v.nullable(NonEmpty)),
			dueDate: v.optional(v.nullable(Day)),
			estimate: v.optional(v.nullable(Estimate)),
			before: v.optional(NonEmpty),
			after: v.optional(NonEmpty),
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);

		if (input.before !== undefined && input.after !== undefined) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Move a work item before another one or after it, not both",
			});
		}
		const placement: Placement | null =
			input.before !== undefined
				? { before: input.before }
				: input.after !== undefined
					? { after: input.after }
					: null;
		if (placement) requireValidPlacement(input.id, placement);

		const oldIssue = (
			await sql`SELECT * FROM issue WHERE id = ${input.id}`
		)[0] as tables["issue"] | undefined;
		if (!oldIssue) throw new ORPCError("NOT_FOUND");

		const { project } = await requireProjectPermission(
			context.headers,
			oldIssue.projectId,
			"content:write",
		);

		const next = {
			state: input.state ?? oldIssue.state,
			title: input.title ?? oldIssue.title,
			description: input.description ?? oldIssue.description,
			type: input.type ?? oldIssue.type,
			priority: input.priority ?? oldIssue.priority,
			assignee:
				input.assignee === undefined ? oldIssue.assignee : input.assignee,
			parentId:
				input.parentId === undefined ? oldIssue.parentId : input.parentId,
			moduleId:
				input.moduleId === undefined ? oldIssue.moduleId : input.moduleId,
			cycleId: input.cycleId === undefined ? oldIssue.cycleId : input.cycleId,
			dueDate: input.dueDate === undefined ? oldIssue.dueDate : input.dueDate,
			estimate:
				input.estimate === undefined ? oldIssue.estimate : input.estimate,
		};

		const stateChanged = next.state !== oldIssue.state;
		const titleChanged = next.title !== oldIssue.title;
		const descriptionChanged = next.description !== oldIssue.description;
		const typeChanged = next.type !== oldIssue.type;
		const priorityChanged = next.priority !== oldIssue.priority;
		const assigneeChanged = next.assignee !== oldIssue.assignee;
		const parentChanged = next.parentId !== oldIssue.parentId;
		const moduleChanged = next.moduleId !== oldIssue.moduleId;
		const cycleChanged = next.cycleId !== oldIssue.cycleId;
		const dueDateChanged = next.dueDate !== oldIssue.dueDate;
		const estimateChanged = next.estimate !== oldIssue.estimate;

		if (
			!stateChanged &&
			!titleChanged &&
			!descriptionChanged &&
			!typeChanged &&
			!priorityChanged &&
			!assigneeChanged &&
			!parentChanged &&
			!moduleChanged &&
			!cycleChanged &&
			!dueDateChanged &&
			!estimateChanged
		) {
			if (!placement) return oldIssue;
			// Reordering the backlog isn't an edit of the item: nothing is logged, and
			// the item keeps its last change time.
			return await sql.begin("IMMEDIATE", async (tx) => {
				await moveRank(tx, oldIssue, placement);
				return (
					(await tx`SELECT * FROM issue WHERE id = ${oldIssue.id}`) as tables["issue"][]
				)[0] as tables["issue"];
			});
		}

		if (parentChanged && next.parentId) {
			await requireValidParent(next.parentId, project.id, oldIssue.id);
		}

		if (moduleChanged && next.moduleId) {
			await requireModuleInProject(next.moduleId, project.id);
		}

		if (cycleChanged && next.cycleId) {
			await requireCycleInProject(next.cycleId, project.id);
		}

		// Read before the write, so the log names what was validated even if the
		// cycle is renamed or deleted a moment later.
		const oldCycleName = cycleChanged
			? await cycleName(oldIssue.cycleId)
			: null;
		const newCycleName = cycleChanged ? await cycleName(next.cycleId) : null;

		// The parent checks run again inside this one statement, so a concurrent move or
		// delete can't slip in between the checks above and the write: the new parent must
		// still exist in this project and must not have this item among its ancestors.
		// Only a real parent change is written and checked, so an item whose parent is gone
		// can still be edited, and an unrelated edit never fails over its parent.
		// The module is checked the same way: it must still exist in this project.
		const setParent = parentChanged ? 1 : 0;
		const setModule = moduleChanged ? 1 : 0;
		// Same for the cycle: it must still exist in this project when the write happens.
		const setCycle = cycleChanged ? 1 : 0;
		const written = await sql.begin("IMMEDIATE", async (tx) => {
			// Inside the write lock, so another process can't delete the state or remove
			// the assignee from the project between these checks and the write.
			if (stateChanged) await requireStateInProject(next.state, project.id);
			if (assigneeChanged && next.assignee) {
				await requireAssigneeInProject(next.assignee, project);
			}
			if (stateChanged || estimateChanged || cycleChanged) {
				const current = (await tx`
					SELECT cycleId FROM issue WHERE id = ${input.id}
				`) as Pick<tables["issue"], "cycleId">[];
				await freezeCompleted(
					tx,
					current.map((row) => row.cycleId),
				);
			}
			const rows = (await tx`
			UPDATE issue SET
				state = ${next.state},
				title = ${next.title},
				description = ${next.description},
				type = ${next.type},
				priority = ${next.priority},
				assignee = ${next.assignee},
				parentId = CASE WHEN ${setParent} = 1 THEN ${next.parentId} ELSE parentId END,
				moduleId = CASE WHEN ${setModule} = 1 THEN ${next.moduleId} ELSE moduleId END,
				cycleId = CASE WHEN ${setCycle} = 1 THEN ${next.cycleId} ELSE cycleId END,
				dueDate = ${next.dueDate},
				estimate = ${next.estimate},
				updatedAt = ${Date.now()},
				updatedBy = ${caller.userId}
			WHERE id = ${input.id}
				AND (
					${setModule} = 0
					OR ${next.moduleId} IS NULL
					OR EXISTS (
						SELECT 1 FROM module
						WHERE module.id = ${next.moduleId} AND module.projectId = ${project.id}
					)
				)
				AND (
					${setCycle} = 0
					OR ${next.cycleId} IS NULL
					OR EXISTS (
						SELECT 1 FROM cycle
						WHERE cycle.id = ${next.cycleId} AND cycle.projectId = ${project.id}
					)
				)
				AND (
					${setParent} = 0
					OR ${next.parentId} IS NULL
					OR (
						EXISTS (
							SELECT 1 FROM issue AS p
							WHERE p.id = ${next.parentId} AND p.projectId = ${project.id}
						)
						AND NOT EXISTS (
							WITH RECURSIVE ancestors(id) AS (
								SELECT ${next.parentId}
								UNION
								SELECT issue.parentId FROM issue
								JOIN ancestors ON issue.id = ancestors.id
								WHERE issue.parentId IS NOT NULL
							)
							SELECT 1 FROM ancestors WHERE id = ${input.id}
						)
					)
				)
			RETURNING id
		`) as { id: string }[];
			if (rows.length > 0 && placement) {
				await moveRank(tx, oldIssue, placement);
			}
			return rows;
		});
		if (written.length === 0) {
			const stillThere = await sql`SELECT id FROM issue WHERE id = ${input.id}`;
			if (stillThere.length === 0) throw new ORPCError("NOT_FOUND");
			if (moduleChanged && next.moduleId) {
				const moduleStillThere = await sql`
					SELECT id FROM module WHERE id = ${next.moduleId} AND projectId = ${project.id}
				`;
				if (moduleStillThere.length === 0) {
					throw new ORPCError("BAD_REQUEST", {
						message: "The module must belong to this project",
					});
				}
			}
			// Say which check failed, so the message fits what the caller changed.
			throw new ORPCError("BAD_REQUEST", {
				message:
					cycleChanged && !parentChanged
						? "The cycle must be in the same project"
						: "The parent must be a work item in the same project, and not below this one",
			});
		}

		const issue = (
			await sql`SELECT * FROM issue WHERE id = ${input.id}`
		)[0] as tables["issue"];
		if (assigneeChanged) await watch(issue.id, [issue.assignee]);

		const event = {
			entityId: issue.id,
			workspaceId: issue.workspaceId,
			actorId: caller.userId,
		};
		const ref = { projectId: issue.projectId, title: issue.title };
		if (stateChanged) {
			eventBus.emit({
				...event,
				type: "issue.status_changed",
				payload: {
					...ref,
					field: "status",
					oldValue: oldIssue.state,
					newValue: issue.state,
					oldName: await stateName(oldIssue.state),
					newName: await stateName(issue.state),
				},
			});
		}
		if (titleChanged) {
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "title",
					oldValue: oldIssue.title,
					newValue: issue.title,
				},
			});
		}
		if (descriptionChanged) {
			// Descriptions can be long, so the log only records that one changed.
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "description",
					oldValue: null,
					newValue: null,
				},
			});
		}
		if (typeChanged) {
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "type",
					oldValue: oldIssue.type,
					newValue: issue.type,
				},
			});
		}
		if (priorityChanged) {
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "priority",
					oldValue: oldIssue.priority,
					newValue: issue.priority,
				},
			});
		}
		if (assigneeChanged) {
			eventBus.emit({
				...event,
				type: "issue.assigned",
				payload: {
					...ref,
					field: "assignee",
					oldValue: oldIssue.assignee,
					newValue: issue.assignee,
					oldName: await displayNameOf(oldIssue.assignee),
					newName: await displayNameOf(issue.assignee),
				},
			});
		}

		if (parentChanged) {
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "parent",
					oldValue: oldIssue.parentId,
					newValue: issue.parentId,
				},
			});
		}

		if (moduleChanged) {
			// Logs the module's name, so the entry still reads well after it is deleted.
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "module",
					oldValue: await moduleName(oldIssue.moduleId),
					newValue: await moduleName(issue.moduleId),
				},
			});
		}

		if (cycleChanged) {
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "cycle",
					oldValue: oldCycleName,
					newValue: newCycleName,
					oldCycleId: oldIssue.cycleId,
					newCycleId: issue.cycleId,
				},
			});
		}

		if (dueDateChanged) {
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "dueDate",
					oldValue: oldIssue.dueDate,
					newValue: issue.dueDate,
				},
			});
		}

		if (estimateChanged) {
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "estimate",
					oldValue: pointsText(oldIssue.estimate),
					newValue: pointsText(issue.estimate),
				},
			});
		}

		return issue;
	});

export const deleteIssue = base
	.input(v.object({ id: v.string() }))
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);

		const issue = (await sql`SELECT * FROM issue WHERE id = ${input.id}`)[0] as
			| tables["issue"]
			| undefined;
		if (!issue) throw new ORPCError("NOT_FOUND");

		await requireProjectPermission(
			context.headers,
			issue.projectId,
			"content:write",
		);

		// Sub-items stay, as top-level items, rather than pointing at something gone.
		const { detached, files } = await sql.begin("IMMEDIATE", async (tx) => {
			const files = await attachmentKeysOfIssue(tx, issue.id);
			const current = (await tx`
				SELECT cycleId FROM issue WHERE id = ${issue.id}
			`) as Pick<tables["issue"], "cycleId">[];
			await freezeCompleted(
				tx,
				current.map((row) => row.cycleId),
			);
			const children = (await tx`
				SELECT id, title FROM issue WHERE parentId = ${issue.id}
			`) as Pick<tables["issue"], "id" | "title">[];
			await tx`
				UPDATE issue SET
					parentId = NULL,
					updatedAt = ${Date.now()},
					updatedBy = ${caller.userId}
				WHERE parentId = ${issue.id}
			`;
			await tx`DELETE FROM issue WHERE id = ${issue.id}`;
			return { detached: children, files };
		});
		await removeAttachmentFiles(files);
		for (const child of detached) {
			eventBus.emit({
				type: "issue.updated",
				entityId: child.id,
				workspaceId: issue.workspaceId,
				actorId: caller.userId,
				payload: {
					projectId: issue.projectId,
					title: child.title,
					field: "parent",
					oldValue: issue.id,
					newValue: null,
				},
			});
		}

		eventBus.emit({
			type: "issue.deleted",
			entityId: issue.id,
			workspaceId: issue.workspaceId,
			actorId: caller.userId,
			payload: { title: issue.title, projectId: issue.projectId },
		});

		return { id: issue.id };
	});

export const createIssue = base
	.input(
		v.object({
			title: Title,
			description: Description,
			state: v.string(),
			type: v.optional(IssueType, "task"),
			priority: v.optional(IssuePriority, "none"),
			// Left out, the item goes to the project's default assignee. Null or an
			// empty string leaves it unassigned.
			assignee: v.optional(v.nullable(v.string())),
			parentId: v.optional(v.string()),
			cycleId: v.optional(NonEmpty),
			moduleId: v.optional(NonEmpty),
			dueDate: v.optional(Day),
			estimate: v.optional(Estimate),
			workspaceId: v.string(),
			projectId: v.string(),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller, project } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"content:write",
		);
		const draft: Omit<tables["issue"], "id" | "rank"> = {
			assignee: input.assignee || null,
			state: input.state,
			title: input.title,
			description: input.description,
			type: input.type,
			priority: input.priority,
			parentId: input.parentId || null,
			moduleId: input.moduleId ?? null,
			cycleId: input.cycleId ?? null,
			dueDate: input.dueDate ?? null,
			estimate: input.estimate ?? null,
			workspaceId: project.workspaceId,
			projectId: project.id,
			createdAt: Date.now(),
			updatedAt: Date.now(),
			createdBy: caller.userId,
			updatedBy: caller.userId,
		};

		let issue: tables["issue"];
		let newCycleName: string | null = null;
		let newModuleName: string | null = null;
		try {
			// In one transaction, so two items created at once don't share a number or
			// a rank. It takes the write lock before reading, so another process's write
			// makes it wait instead of failing, and can't change what the checks saw.
			issue = await sql.begin("IMMEDIATE", async (tx) => {
				await requireStateInProject(input.state, project.id);
				if (input.assignee) {
					await requireAssigneeInProject(input.assignee, project);
				} else if (input.assignee === undefined) {
					// Read inside the lock: removing a member clears the default in the
					// same kind of transaction, so this is always a current member.
					const [current] = (await tx`
						SELECT defaultAssigneeUserId FROM project WHERE id = ${project.id}
					`) as Pick<tables["project"], "defaultAssigneeUserId">[];
					draft.assignee = current?.defaultAssigneeUserId ?? null;
				}
				if (input.parentId) {
					await requireValidParent(input.parentId, project.id);
				}
				if (input.cycleId) {
					await requireCycleInProject(input.cycleId, project.id);
				}
				if (input.moduleId) {
					await requireModuleInProject(input.moduleId, project.id);
				}
				// Read with the checks, so the log names what was validated even if the
				// cycle or module is renamed or deleted a moment later.
				newCycleName = await cycleName(input.cycleId ?? null);
				newModuleName = await moduleName(input.moduleId ?? null);

				const [counter] = (await tx`
					UPDATE project_counter SET lastNumber = lastNumber + 1
					WHERE projectId = ${project.id}
					RETURNING lastNumber`) as Pick<
					tables["project_counter"],
					"lastNumber"
				>[];
				if (!counter) throw new Error(`Project ${project.id} has no counter`);
				const row = {
					...draft,
					id: `${project.id}-${counter.lastNumber}`,
					rank: await rankAtEnd(tx, project.id),
				};
				await tx`INSERT INTO issue ${tx(row)}`;
				return row;
			});
		} catch (e) {
			if (e instanceof SQL.SQLiteError) {
				if (e.code === "SQLITE_CONSTRAINT_PRIMARYKEY") {
					throw new ORPCError("CONFLICT", {
						message: "An issue with this name already exists",
					});
				}
			}
			throw e;
		}

		await watch(issue.id, [issue.createdBy, issue.assignee]);

		eventBus.emit({
			type: "issue.created",
			entityId: issue.id,
			actorId: caller.userId,
			workspaceId: issue.workspaceId,
			payload: { title: issue.title, projectId: issue.projectId },
		});
		await logInitialFields(issue, caller.userId, {
			cycle: newCycleName,
			module: newModuleName,
		});

		return issue;
	});

// A copy starts over: it goes to the project's default state, unassigned, outside
// any cycle, with no due date or sub-items. What describes the work comes along.
export const duplicateIssue = base
	.input(v.object({ id: v.string() }))
	.handler(async ({ input, context }) => {
		const found = (await sql`SELECT * FROM issue WHERE id = ${input.id}`)[0] as
			| tables["issue"]
			| undefined;
		if (!found) throw new ORPCError("NOT_FOUND");
		const { caller, project } = await requireProjectPermission(
			context.headers,
			found.projectId,
			"content:write",
		);

		const { issue, labelNames, newModuleName } = await sql.begin(
			"IMMEDIATE",
			async (tx) => {
				// Read again inside the lock, so the copy matches the item as it is now.
				const original = (
					await tx`SELECT * FROM issue WHERE id = ${found.id}`
				)[0] as tables["issue"] | undefined;
				if (!original) throw new ORPCError("NOT_FOUND");
				const [state] = (await tx`
					SELECT id FROM state WHERE projectId = ${project.id}
					ORDER BY isDefault DESC, position, id
					LIMIT 1
				`) as Pick<tables["state"], "id">[];
				if (!state) {
					throw new ORPCError("BAD_REQUEST", {
						message: "This project has no states to put the copy in.",
					});
				}
				const labels = (await tx`
					SELECT label.id, label.name FROM issue_label
					JOIN label ON label.id = issue_label.labelId
					WHERE issue_label.issueId = ${original.id}
					ORDER BY label.name COLLATE NOCASE, label.id
				`) as Pick<tables["label"], "id" | "name">[];

				const [counter] = (await tx`
					UPDATE project_counter SET lastNumber = lastNumber + 1
					WHERE projectId = ${project.id}
					RETURNING lastNumber`) as Pick<
					tables["project_counter"],
					"lastNumber"
				>[];
				if (!counter) throw new Error(`Project ${project.id} has no counter`);
				const now = Date.now();
				const row: tables["issue"] = {
					id: `${project.id}-${counter.lastNumber}`,
					title: `Copy of ${original.title}`.slice(0, 120),
					description: original.description,
					state: state.id,
					type: original.type,
					priority: original.priority,
					assignee: null,
					parentId: original.parentId,
					moduleId: original.moduleId,
					cycleId: null,
					dueDate: null,
					estimate: original.estimate,
					rank: await rankAtEnd(tx, project.id),
					workspaceId: project.workspaceId,
					projectId: project.id,
					createdAt: now,
					updatedAt: now,
					createdBy: caller.userId,
					updatedBy: caller.userId,
				};
				await tx`INSERT INTO issue ${tx(row)}`;
				if (labels.length > 0) {
					const links: tables["issue_label"][] = labels.map((label) => ({
						issueId: row.id,
						labelId: label.id,
					}));
					await tx`INSERT INTO issue_label ${tx(links)}`;
				}
				return {
					issue: row,
					labelNames: labels.map((label) => label.name),
					newModuleName: await moduleName(row.moduleId),
				};
			},
		);

		await watch(issue.id, [issue.createdBy]);

		eventBus.emit({
			type: "issue.created",
			entityId: issue.id,
			actorId: caller.userId,
			workspaceId: issue.workspaceId,
			payload: {
				title: issue.title,
				projectId: issue.projectId,
				field: "duplicate",
				relatedId: found.id,
			},
		});
		await logInitialFields(issue, caller.userId, {
			cycle: null,
			module: newModuleName,
		});
		for (const name of labelNames) {
			eventBus.emit({
				type: "issue.label_added",
				entityId: issue.id,
				actorId: caller.userId,
				workspaceId: issue.workspaceId,
				payload: {
					title: issue.title,
					projectId: issue.projectId,
					field: "label",
					oldValue: null,
					newValue: name,
				},
			});
		}

		return issue;
	});
