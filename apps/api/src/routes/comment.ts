import { ORPCError } from "@orpc/server";
import { Auth } from "@smelp/auth";
import { DB, DEFAULTS, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import * as v from "valibot";
import {
	requireIssueRead,
	requireProjectPermission,
	requireUser,
} from "../lib/access";
import {
	attachmentKeysOfComment,
	removeAttachmentFiles,
} from "../lib/attachments";
import { mentionedUserIds } from "../lib/mentions";
import { toPage } from "../lib/pages";
import { watch } from "../lib/watchers";
import { base } from "../orpc";

const sql = new DB().sqlite;
const auth = new Auth();

async function findIssueOrThrow(issueId: string) {
	const issue = (
		await sql`SELECT * FROM issue WHERE id = ${issueId} AND deletedAt IS NULL`
	)[0] as tables["issue"] | undefined;
	if (!issue) throw new ORPCError("NOT_FOUND");
	return issue;
}

export type CommentReaction = {
	emoji: string;
	count: number;
	/** Whether the current user is one of the people who reacted. */
	reacted: boolean;
	/** Display names of everyone who reacted, oldest reaction first. */
	users: string[];
};

// A comment can be 10 KB, so a page stays under about a megabyte.
export const COMMENTS_PAGE_SIZE = 100;

export const findComments = base
	.input(
		v.object({
			issueId: v.string(),
			after: v.optional(v.object({ createdAt: v.number(), id: v.string() })),
		}),
	)
	.handler(async ({ input, context }) => {
		const { issue, viewer } = await requireIssueRead(
			context.headers,
			input.issueId,
		);

		const afterCursor = input.after
			? sql`AND (comment.createdAt, comment.id) > (${input.after.createdAt}, ${input.after.id})`
			: sql``;
		const rows = (await sql`
			SELECT
				comment.*,
				COALESCE(
					auth_user.displayName,
					'Automation: ' || comment.automationRuleName
				) AS authorName,
				auth_user.image AS authorImage
			FROM comment
			LEFT JOIN auth_user ON auth_user.id = comment.authorId
			WHERE comment.issueId = ${issue.id}
				${afterCursor}
			ORDER BY comment.createdAt ASC, comment.id ASC
			LIMIT ${COMMENTS_PAGE_SIZE + 1}
		`) as (tables["comment"] & {
			authorName: string | null;
			authorImage: string | null;
		})[];
		const page = toPage(rows, COMMENTS_PAGE_SIZE, ({ createdAt, id }) => ({
			createdAt,
			id,
		}));
		const commentIds = page.items.map(({ id }) => id);

		const reactionRows = (
			commentIds.length === 0
				? []
				: await sql`
					SELECT
						comment_reaction.commentId,
						comment_reaction.emoji,
						comment_reaction.userId,
						auth_user.displayName AS userName
					FROM comment_reaction
					JOIN auth_user ON auth_user.id = comment_reaction.userId
					WHERE comment_reaction.commentId IN ${sql(commentIds)}
					ORDER BY comment_reaction.createdAt ASC, comment_reaction.rowid ASC
				`
		) as {
			commentId: string;
			emoji: string;
			userId: string;
			userName: string;
		}[];

		const byComment = new Map<string, Map<string, CommentReaction>>();
		for (const row of reactionRows) {
			const reactions = byComment.get(row.commentId) ?? new Map();
			const reaction: CommentReaction = reactions.get(row.emoji) ?? {
				emoji: row.emoji,
				count: 0,
				reacted: false,
				users: [],
			};
			reaction.count += 1;
			reaction.reacted ||=
				viewer.kind === "user" && row.userId === viewer.userId;
			reaction.users.push(row.userName);
			reactions.set(row.emoji, reaction);
			byComment.set(row.commentId, reactions);
		}

		return {
			items: page.items.map((comment) => ({
				...comment,
				reactions: [...(byComment.get(comment.id)?.values() ?? [])],
			})),
			next: page.next,
		};
	});

// Reactions are limited to a small fixed set (DEFAULTS.REACTION_EMOJIS), which keeps
// them tidy and avoids having to validate arbitrary emoji sequences. They are light
// participation, so like comments they are open to read-only guests, but not on an
// archived project. They deliberately leave no activity-feed entry or event.
export const setReaction = base
	.input(
		v.object({
			commentId: v.string(),
			emoji: v.picklist(DEFAULTS.REACTION_EMOJIS),
			// The desired state, so repeated or concurrent calls end up the same.
			reacted: v.boolean(),
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);

		const comment = (
			await sql`SELECT * FROM comment WHERE id = ${input.commentId}`
		)[0] as tables["comment"] | undefined;
		if (!comment) throw new ORPCError("NOT_FOUND");

		const issue = await findIssueOrThrow(comment.issueId);
		await requireProjectPermission(
			context.headers,
			issue.projectId,
			"space:read",
			{ write: true },
		);

		if (!input.reacted) {
			await sql`
				DELETE FROM comment_reaction
				WHERE commentId = ${comment.id}
					AND userId = ${caller.userId}
					AND emoji = ${input.emoji}
			`;
			return { reacted: false };
		}

		const reaction: tables["comment_reaction"] = {
			commentId: comment.id,
			userId: caller.userId,
			emoji: input.emoji,
			createdAt: Date.now(),
		};
		await sql`INSERT OR IGNORE INTO comment_reaction ${sql(reaction)}`;
		return { reacted: true };
	});

export const createComment = base
	.input(
		v.object({
			issueId: v.string(),
			body: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(10_000)),
			// The id of an earlier comment on the same item that this one answers.
			replyToId: v.optional(v.nullable(v.string())),
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		const issue = await findIssueOrThrow(input.issueId);
		// Anyone in the project can join the discussion, including read-only guests.
		await requireProjectPermission(
			context.headers,
			issue.projectId,
			"space:read",
			{ write: true },
		);

		if (input.replyToId) {
			const [parent] = await sql`
				SELECT id FROM comment
				WHERE id = ${input.replyToId} AND issueId = ${issue.id}
			`;
			if (!parent) {
				throw new ORPCError("BAD_REQUEST", {
					message: "The comment you replied to is no longer on this item.",
				});
			}
		}

		const comment: tables["comment"] = {
			id: crypto.randomUUID(),
			issueId: issue.id,
			authorId: caller.userId,
			body: input.body,
			createdAt: Date.now(),
			editedAt: null,
			replyToId: input.replyToId ?? null,
			automationRuleName: null,
		};
		await sql`INSERT INTO comment ${sql(comment)}`;
		await watch(issue.id, [caller.userId]);

		eventBus.emit({
			type: "comment.created",
			entityId: comment.id,
			workspaceId: issue.workspaceId,
			actorId: caller.userId,
			payload: {
				issueId: issue.id,
				projectId: issue.projectId,
				title: issue.title,
			},
		});

		return comment;
	});

export const updateComment = base
	.input(
		v.object({
			commentId: v.string(),
			body: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(10_000)),
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);

		const comment = (
			await sql`SELECT * FROM comment WHERE id = ${input.commentId}`
		)[0] as tables["comment"] | undefined;
		if (!comment) throw new ORPCError("NOT_FOUND");

		const issue = await findIssueOrThrow(comment.issueId);
		await requireProjectPermission(
			context.headers,
			issue.projectId,
			"space:read",
			{ write: true },
		);

		// Only the author can reword a comment, admins included: it speaks for them.
		if (comment.authorId !== caller.userId) {
			throw new ORPCError("FORBIDDEN");
		}

		const updated: tables["comment"] = {
			...comment,
			body: input.body,
			editedAt: Date.now(),
		};
		await sql`
			UPDATE comment
			SET body = ${updated.body}, editedAt = ${updated.editedAt}
			WHERE id = ${comment.id}
		`;

		const mentionedBefore = mentionedUserIds(comment.body);
		eventBus.emit({
			type: "comment.updated",
			entityId: comment.id,
			workspaceId: issue.workspaceId,
			actorId: caller.userId,
			payload: {
				issueId: issue.id,
				projectId: issue.projectId,
				title: issue.title,
				addedMentions: mentionedUserIds(input.body).filter(
					(id) => !mentionedBefore.includes(id),
				),
			},
		});

		return updated;
	});

export const deleteComment = base
	.input(v.object({ id: v.string() }))
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);

		const comment = (
			await sql`SELECT * FROM comment WHERE id = ${input.id}`
		)[0] as tables["comment"] | undefined;
		if (!comment) throw new ORPCError("NOT_FOUND");

		const issue = await findIssueOrThrow(comment.issueId);
		const { project } = await requireProjectPermission(
			context.headers,
			issue.projectId,
			"space:read",
			{ write: true },
		);

		// Authors can remove their own comments; project admins can remove any.
		const canDelete =
			comment.authorId === caller.userId ||
			(await auth.userHasPermission(
				caller.userId,
				project.spaceId,
				"space:update",
			));
		if (!canDelete) throw new ORPCError("FORBIDDEN");

		const files = await sql.begin("IMMEDIATE", async (tx) => {
			const files = await attachmentKeysOfComment(tx, comment.id);
			await tx`DELETE FROM comment WHERE id = ${comment.id}`;
			return files;
		});
		await removeAttachmentFiles(files);

		return { id: comment.id };
	});
