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
	type CustomFieldChange,
	CustomFieldValuesInput,
	copyCustomFieldValues,
	customFieldsOfProject,
	customFieldValuesOf,
	emitCustomFieldChanges,
	writeCustomFieldValues,
} from "../lib/custom-field-values";
import { freezeCompleted } from "../lib/cycle-snapshot";
import { Day } from "../lib/day";
import { Estimate, pointsText } from "../lib/estimate";
import { currentIssueId } from "../lib/issue-redirect";
import {
	copyIssueReleases,
	emitReleaseChanges,
	type ReleaseChange,
	ReleaseIdsInput,
	releaseIdsOfIssue,
	writeIssueReleases,
} from "../lib/issue-releases";
import { defaultIssueType, requireIssueType } from "../lib/issue-type";
import {
	emitLabelsAdded,
	LabelIdsInput,
	labelIdsOfIssue,
	labelNamesInProject,
} from "../lib/labels";
import { mentionedUserIds } from "../lib/mentions";
import { displayNameOf } from "../lib/names";
import {
	moveRank,
	type Placement,
	rankAtEnd,
	requireValidPlacement,
} from "../lib/rank";
import { chooseResolution, emitResolutionChange } from "../lib/resolution";
import { watch } from "../lib/watchers";
import { leaveState } from "../lib/workflow-approval";
import { requireMayMoveInto } from "../lib/workflow-move-permission";
import {
	labelCountOf,
	requireFieldsToEnter,
} from "../lib/workflow-required-fields";
import { requireMoveAllowed } from "../lib/workflow-transitions";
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
		await sql`SELECT id, projectId, parentId FROM issue WHERE id = ${parentId} AND deletedAt IS NULL`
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
// The name of one of the project's types, in any case. The handler checks it.
const IssueType = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40));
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

		return {
			...issue,
			labelIds: await labelIdsOfIssue(issue.id),
			customFields: await customFieldValuesOf(issue.id),
			...(await releaseIdsOfIssue(issue.id)),
		};
	});

export const updateIssue = base
	.input(
		v.object({
			id: v.string(),
			state: v.optional(v.string()),
			title: v.optional(Title),
			description: v.optional(Description),
			// The description the edit started from. When it no longer matches, the
			// write is refused, so someone else's newer text isn't silently replaced.
			baseDescription: v.optional(v.string()),
			type: v.optional(IssueType),
			priority: v.optional(IssuePriority),
			assignee: v.optional(v.nullable(NonEmpty)),
			parentId: v.optional(v.nullable(NonEmpty)),
			moduleId: v.optional(v.nullable(NonEmpty)),
			cycleId: v.optional(v.nullable(NonEmpty)),
			dueDate: v.optional(v.nullable(Day)),
			estimate: v.optional(v.nullable(Estimate)),
			// Values by field id; null clears one. Fields left out keep their value.
			customFields: v.optional(CustomFieldValuesInput),
			// Release ids of the item's project. A list replaces the item's list of
			// that kind; one left out keeps its releases.
			fixReleaseIds: v.optional(ReleaseIdsInput),
			affectsReleaseIds: v.optional(ReleaseIdsInput),
			// Why it's closed, for an item that is or ends up in a completed or
			// cancelled state. Left out, such an item gets the project's default.
			resolutionId: v.optional(NonEmpty),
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

		const found = (
			await sql`SELECT projectId FROM issue WHERE id = ${input.id} AND deletedAt IS NULL`
		)[0] as Pick<tables["issue"], "projectId"> | undefined;
		if (!found) throw new ORPCError("NOT_FOUND");

		const { project, access } = await requireProjectPermission(
			context.headers,
			found.projectId,
			"content:write",
		);

		// Everything from reading the item to writing it happens under the write lock.
		// Reading it earlier would let two edits of different fields both merge into
		// the same old row, and the slower one would put back the other's old value.
		// Moving an item gives it a new id, so its project can't change under us.
		const result = await sql.begin("IMMEDIATE", async (tx) => {
			const oldIssue = (
				(await tx`SELECT * FROM issue WHERE id = ${input.id} AND deletedAt IS NULL`) as tables["issue"][]
			)[0];
			if (!oldIssue) throw new ORPCError("NOT_FOUND");
			const reread = async () =>
				(
					(await tx`SELECT * FROM issue WHERE id = ${input.id} AND deletedAt IS NULL`) as tables["issue"][]
				)[0] as tables["issue"];

			const next = {
				state: input.state ?? oldIssue.state,
				title: input.title ?? oldIssue.title,
				description: input.description ?? oldIssue.description,
				type:
					input.type === undefined
						? oldIssue.type
						: (await requireIssueType(oldIssue.projectId, input.type, tx)).name,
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

			const changed = {
				state: next.state !== oldIssue.state,
				title: next.title !== oldIssue.title,
				description: next.description !== oldIssue.description,
				type: next.type !== oldIssue.type,
				priority: next.priority !== oldIssue.priority,
				assignee: next.assignee !== oldIssue.assignee,
				parent: next.parentId !== oldIssue.parentId,
				module: next.moduleId !== oldIssue.moduleId,
				cycle: next.cycleId !== oldIssue.cycleId,
				dueDate: next.dueDate !== oldIssue.dueDate,
				estimate: next.estimate !== oldIssue.estimate,
			};

			if (
				changed.description &&
				input.baseDescription !== undefined &&
				input.baseDescription !== oldIssue.description
			) {
				throw new ORPCError("CONFLICT", {
					message:
						"Someone else changed this description while you were editing it, so your edit wasn't saved.",
					data: { description: oldIssue.description },
				});
			}

			const customChanges = input.customFields
				? await writeCustomFieldValues(
						tx,
						oldIssue,
						project.spaceId,
						input.customFields,
					)
				: [];
			const releaseChanges = await writeIssueReleases(tx, oldIssue, {
				fixReleaseIds: input.fixReleaseIds,
				affectsReleaseIds: input.affectsReleaseIds,
			});
			const resolutionChanged = await chooseResolution(
				tx,
				oldIssue,
				next.state,
				input.resolutionId,
			);

			if (!Object.values(changed).some(Boolean)) {
				// Reordering the backlog isn't an edit of the item: nothing is logged,
				// and the item keeps its last change time.
				if (placement) await moveRank(tx, oldIssue, placement);
				if (
					customChanges.length > 0 ||
					releaseChanges.length > 0 ||
					resolutionChanged
				) {
					await tx`
						UPDATE issue SET updatedAt = ${Date.now()}, updatedBy = ${caller.userId}
						WHERE id = ${input.id}
					`;
				}
				return {
					oldIssue,
					issue: await reread(),
					changed: null,
					customChanges,
					releaseChanges,
					resolutionChanged,
				};
			}

			// Only a real parent change is checked, so an item whose parent is gone can
			// still be edited, and an unrelated edit never fails over its parent.
			if (changed.parent && next.parentId) {
				await requireValidParent(next.parentId, project.id, oldIssue.id);
			}
			if (changed.module && next.moduleId) {
				await requireModuleInProject(next.moduleId, project.id);
			}
			if (changed.cycle && next.cycleId) {
				await requireCycleInProject(next.cycleId, project.id);
			}
			if (changed.state) {
				await requireStateInProject(next.state, project.id);
				await requireMoveAllowed(tx, project.id, oldIssue.state, next.state);
				await requireMayMoveInto(tx, {
					access,
					userId: caller.userId,
					stateId: next.state,
					assignees: [next.assignee],
				});
				await requireFieldsToEnter(tx, next.state, next, () =>
					labelCountOf(tx, oldIssue.id),
				);
				await leaveState(tx, oldIssue, next.state);
			}
			if (changed.assignee && next.assignee) {
				await requireAssigneeInProject(next.assignee, project);
			}

			// Read before the write, so the log names the cycles as they were when
			// the item moved, even if one is renamed or deleted a moment later.
			const oldCycleName = changed.cycle
				? await cycleName(oldIssue.cycleId)
				: null;
			const newCycleName = changed.cycle ? await cycleName(next.cycleId) : null;

			if (changed.state || changed.estimate || changed.cycle) {
				await freezeCompleted(tx, [oldIssue.cycleId]);
			}
			await tx`
				UPDATE issue SET
					state = ${next.state},
					title = ${next.title},
					description = ${next.description},
					type = ${next.type},
					priority = ${next.priority},
					assignee = ${next.assignee},
					parentId = ${next.parentId},
					moduleId = ${next.moduleId},
					cycleId = ${next.cycleId},
					dueDate = ${next.dueDate},
					estimate = ${next.estimate},
					updatedAt = ${Date.now()},
					updatedBy = ${caller.userId}
				WHERE id = ${input.id}
			`;
			if (placement) await moveRank(tx, oldIssue, placement);
			return {
				oldIssue,
				issue: await reread(),
				changed,
				oldCycleName,
				newCycleName,
				customChanges,
				releaseChanges,
				resolutionChanged,
			};
		});

		await emitCustomFieldChanges(
			result.issue,
			caller.userId,
			result.customChanges,
		);
		emitReleaseChanges(result.issue, caller.userId, result.releaseChanges);
		const withValues = async (issue: tables["issue"]) => ({
			...issue,
			customFields: await customFieldValuesOf(issue.id),
			...(await releaseIdsOfIssue(issue.id)),
		});
		if (!result.changed) {
			if (result.resolutionChanged) {
				await emitResolutionChange(
					result.oldIssue,
					result.issue,
					caller.userId,
				);
			}
			return withValues(result.issue);
		}
		const { oldIssue, issue, oldCycleName, newCycleName } = result;
		const {
			state: stateChanged,
			title: titleChanged,
			description: descriptionChanged,
			type: typeChanged,
			priority: priorityChanged,
			assignee: assigneeChanged,
			parent: parentChanged,
			module: moduleChanged,
			cycle: cycleChanged,
			dueDate: dueDateChanged,
			estimate: estimateChanged,
		} = result.changed;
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
			const mentionedBefore = mentionedUserIds(oldIssue.description);
			// Descriptions can be long, so the log only records that one changed.
			eventBus.emit({
				...event,
				type: "issue.updated",
				payload: {
					...ref,
					field: "description",
					oldValue: null,
					newValue: null,
					addedMentions: mentionedUserIds(issue.description).filter(
						(id) => !mentionedBefore.includes(id),
					),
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

		// After the state change, so closing with a resolution reads in that order.
		if (result.resolutionChanged) {
			await emitResolutionChange(oldIssue, issue, caller.userId);
		}

		return withValues(issue);
	});

export const deleteIssue = base
	.input(v.object({ id: v.string() }))
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);

		const issue = (
			await sql`SELECT * FROM issue WHERE id = ${input.id} AND deletedAt IS NULL`
		)[0] as tables["issue"] | undefined;
		if (!issue) throw new ORPCError("NOT_FOUND");

		await requireProjectPermission(
			context.headers,
			issue.projectId,
			"content:write",
		);

		// The item goes to the trash with its comments, links and files, so it can be
		// restored. Sub-items stay, as top-level items, rather than pointing at
		// something that's gone from the board.
		const detached = await sql.begin("IMMEDIATE", async (tx) => {
			const current = (await tx`
				SELECT cycleId FROM issue WHERE id = ${issue.id} AND deletedAt IS NULL
			`) as Pick<tables["issue"], "cycleId">[];
			if (current.length === 0) throw new ORPCError("NOT_FOUND");
			await freezeCompleted(
				tx,
				current.map((row) => row.cycleId),
			);
			const children = (await tx`
				SELECT id, title FROM issue
				WHERE parentId = ${issue.id} AND deletedAt IS NULL
			`) as Pick<tables["issue"], "id" | "title">[];
			const now = Date.now();
			await tx`
				UPDATE issue SET
					parentId = NULL,
					updatedAt = ${now},
					updatedBy = ${caller.userId}
				WHERE parentId = ${issue.id}
			`;
			await tx`
				UPDATE issue SET deletedAt = ${now}, deletedBy = ${caller.userId}
				WHERE id = ${issue.id}
			`;
			return children;
		});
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
			// Left out, the project's first type.
			type: v.optional(IssueType),
			priority: v.optional(IssuePriority, "none"),
			// Left out, the item goes to the project's default assignee. Null or an
			// empty string leaves it unassigned.
			assignee: v.optional(v.nullable(v.string())),
			parentId: v.optional(v.string()),
			cycleId: v.optional(NonEmpty),
			moduleId: v.optional(NonEmpty),
			dueDate: v.optional(Day),
			estimate: v.optional(Estimate),
			// Values by field id. Null or an empty value leaves a field unset.
			customFields: v.optional(CustomFieldValuesInput),
			// Label ids of the project, so a state that asks for a label can be
			// entered right away.
			labelIds: v.optional(LabelIdsInput),
			// Release ids of the project.
			fixReleaseIds: v.optional(ReleaseIdsInput),
			affectsReleaseIds: v.optional(ReleaseIdsInput),
			workspaceId: v.string(),
			projectId: v.string(),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller, project, access } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"content:write",
		);
		const type =
			input.type === undefined
				? await defaultIssueType(project.id)
				: await requireIssueType(project.id, input.type);
		const draft: Omit<tables["issue"], "id" | "rank"> = {
			assignee: input.assignee || null,
			state: input.state,
			title: input.title,
			description: input.description,
			type: type.name,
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
			deletedAt: null,
			deletedBy: null,
			// A trigger sets it when the item starts in a closed state.
			resolutionId: null,
		};

		let issue: tables["issue"];
		let newCycleName: string | null = null;
		let newModuleName: string | null = null;
		let customChanges: CustomFieldChange[] = [];
		let releaseChanges: ReleaseChange[] = [];
		let labelNames: string[] = [];
		const labelIds = [...new Set(input.labelIds ?? [])];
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
				await requireMayMoveInto(tx, {
					access,
					userId: caller.userId,
					stateId: input.state,
					assignees: [draft.assignee],
					creating: true,
				});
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
				labelNames = await labelNamesInProject(tx, labelIds, project.id);
				if (!context.skipRequiredFields) {
					await requireFieldsToEnter(
						tx,
						input.state,
						draft,
						() => labelIds.length,
					);
				}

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
				if (labelIds.length > 0) {
					const links: tables["issue_label"][] = labelIds.map((labelId) => ({
						issueId: row.id,
						labelId,
					}));
					await tx`INSERT INTO issue_label ${tx(links)}`;
				}
				if (input.customFields) {
					customChanges = await writeCustomFieldValues(
						tx,
						row,
						project.spaceId,
						input.customFields,
					);
				}
				releaseChanges = await writeIssueReleases(tx, row, {
					fixReleaseIds: input.fixReleaseIds,
					affectsReleaseIds: input.affectsReleaseIds,
				});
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
			payload: {
				title: issue.title,
				projectId: issue.projectId,
				addedMentions: mentionedUserIds(issue.description),
			},
		});
		await logInitialFields(issue, caller.userId, {
			cycle: newCycleName,
			module: newModuleName,
		});
		emitLabelsAdded(issue, caller.userId, labelNames);
		await emitCustomFieldChanges(issue, caller.userId, customChanges);
		emitReleaseChanges(issue, caller.userId, releaseChanges);

		return {
			...issue,
			customFields: await customFieldValuesOf(issue.id),
			...(await releaseIdsOfIssue(issue.id)),
		};
	});

// A copy starts over: it goes to the project's default state, unassigned, outside
// any cycle, with no due date or sub-items. What describes the work comes along.
export const duplicateIssue = base
	.input(v.object({ id: v.string() }))
	.handler(async ({ input, context }) => {
		const found = (
			await sql`SELECT * FROM issue WHERE id = ${input.id} AND deletedAt IS NULL`
		)[0] as tables["issue"] | undefined;
		if (!found) throw new ORPCError("NOT_FOUND");
		const { caller, project } = await requireProjectPermission(
			context.headers,
			found.projectId,
			"content:write",
		);

		const { issue, labelNames, newModuleName, releases } = await sql.begin(
			"IMMEDIATE",
			async (tx) => {
				// Read again inside the lock, so the copy matches the item as it is now.
				const original = (
					await tx`SELECT * FROM issue WHERE id = ${found.id} AND deletedAt IS NULL`
				)[0] as tables["issue"] | undefined;
				if (!original) throw new ORPCError("NOT_FOUND");
				// The copy goes to the default state even when that state requires
				// fields the copy doesn't keep, like an assignee: they apply to its
				// next move.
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
					deletedAt: null,
					deletedBy: null,
					resolutionId: null,
				};
				await tx`INSERT INTO issue ${tx(row)}`;
				await copyCustomFieldValues(tx, original.id, row.id);
				const releases = await copyIssueReleases(tx, original.id, row.id);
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
					releases,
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
		const copied = await customFieldValuesOf(issue.id);
		await emitCustomFieldChanges(
			issue,
			caller.userId,
			(await customFieldsOfProject(issue.projectId)).flatMap((field) => {
				const value = copied[field.id];
				return value === undefined
					? []
					: [{ field, oldValue: null, newValue: value }];
			}),
		);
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
		emitReleaseChanges(issue, caller.userId, releases);

		return issue;
	});
