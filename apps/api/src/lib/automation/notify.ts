import { ORPCError } from "@orpc/server";
import { DB, type NotifyAction, type tables } from "@smelp/db";
import type { AutomationRef } from "@smelp/events";
import * as v from "valibot";
import { deliver } from "../notifications";
import { watcherIds } from "../watchers";
import { sendToWebhook } from "../webhooks";

const sql = new DB().sqlite;

const NonEmpty = v.pipe(v.string(), v.minLength(1));

/** The notify and send-to-webhook actions, as a rule takes them. */
export const NOTIFY_ACTION_SCHEMAS = [
	v.object({
		type: v.literal("notify"),
		to: v.picklist(["assignee", "reporter", "watchers"]),
	}),
	v.object({
		type: v.literal("notify"),
		to: v.literal("user"),
		userId: NonEmpty,
	}),
	v.object({ type: v.literal("send_webhook"), webhookId: NonEmpty }),
] as const;

/** The event type a webhook gets when a rule sends it an item. */
export const RULE_RAN_EVENT = "automation.rule_ran";

const isNotifyAction = (action: { type: string }): action is NotifyAction =>
	action.type === "notify" || action.type === "send_webhook";

/**
 * Checks that the person a notify action names is in the project, and that a
 * send-to-webhook action names one of the project's own webhooks.
 */
export async function requireValidNotifyActions(
	project: tables["project"],
	actions: { type: string }[],
) {
	for (const action of actions.filter(isNotifyAction)) {
		if (action.type === "notify" && action.to === "user") {
			const [member] = await sql`
				SELECT id FROM auth_space_member
				WHERE spaceId = ${project.spaceId} AND userId = ${action.userId}
			`;
			if (!member) {
				throw new ORPCError("BAD_REQUEST", {
					message: "A rule can only notify project members.",
				});
			}
		}
		if (action.type === "send_webhook") {
			const [webhook] = await sql`
				SELECT id FROM webhook
				WHERE id = ${action.webhookId} AND projectId = ${project.id}
			`;
			if (!webhook) {
				throw new ORPCError("BAD_REQUEST", {
					message: "The webhook must be one of the project's webhooks.",
				});
			}
		}
	}
}

type Item = Pick<
	tables["issue"],
	"id" | "title" | "assignee" | "createdBy" | "projectId" | "workspaceId"
>;

async function recipients(
	action: NotifyAction & { type: "notify" },
	item: Item,
) {
	switch (action.to) {
		case "assignee":
			return item.assignee ? [item.assignee] : [];
		case "reporter":
			return item.createdBy ? [item.createdBy] : [];
		case "watchers":
			return watcherIds(item.id);
		case "user":
			return [action.userId];
	}
}

/**
 * Does a notify or send-to-webhook action on an item. Returns why it couldn't,
 * for the run log, or null once it's done.
 */
export async function applyNotifyAction(
	action: NotifyAction,
	issueId: string,
	automation: AutomationRef,
): Promise<string | null> {
	const [item] = (await sql`
		SELECT id, title, assignee, createdBy, projectId, workspaceId FROM issue
		WHERE id = ${issueId} AND deletedAt IS NULL
	`) as Item[];
	if (!item) return "The work item is gone.";
	const actorName = `Automation: ${automation.ruleName}`;

	if (action.type === "notify") {
		// deliver() leaves out whoever can no longer read the project, and each
		// person's preferences decide on inbox, email and push.
		await deliver(
			[
				{
					type: "automation",
					userIds: await recipients(action, item),
					issueId: item.id,
					projectId: item.projectId,
					commentId: null,
					title: item.title,
				},
			],
			{
				workspaceId: item.workspaceId,
				actorId: null,
				actorLogin: actorName,
				actorName,
			},
		);
		return null;
	}

	const [webhook] = (await sql`
		SELECT * FROM webhook
		WHERE id = ${action.webhookId} AND projectId = ${item.projectId}
	`) as tables["webhook"][];
	if (!webhook) return "The webhook this rule sends to was deleted.";
	if (webhook.active !== 1) return "The webhook this rule sends to is paused.";
	await sendToWebhook(webhook, {
		type: RULE_RAN_EVENT,
		workspaceId: item.workspaceId,
		projectId: item.projectId,
		entityId: item.id,
		payload: { projectId: item.projectId, title: item.title, automation },
	});
	return null;
}
