import { roleHasPermission } from "@smelp/auth";
import { DB, type tables, Utils } from "@smelp/db";
import type { DomainEvent, DomainEventType } from "@smelp/events";
import { eventBus } from "@smelp/events";
import { holdForDigest } from "./email-digest";
import { isMailEnabled, sendNotificationEmail } from "./mail";
import { mentionedUserIds, plainMentions } from "./mentions";
import {
	type NotificationChannel,
	preferencesOf,
} from "./notification-preferences";
import { pushTo } from "./push";
import { RateLimiter } from "./rate-limit";
import { watcherIds } from "./watchers";
import { approvalRuleOf, approverIdsOf } from "./workflow-approval";

const sql = new DB().sqlite;
const utils = new Utils();

type NotificationType = tables["notification"]["type"];

// What one event means for the inbox: who is told, and why. When a person is in
// several drafts of one event, the first one wins.
export type Draft = {
	type: NotificationType;
	userIds: string[];
	issueId: string;
	projectId: string;
	commentId: string | null;
	title: string;
};

type Rule<T extends DomainEventType> = (
	event: Extract<DomainEvent, { type: T }>,
) => Promise<Draft[]>;

// To notify people about another kind of event, add a rule here that says who
// should hear about it. Everything else (never telling people about their own
// actions, checking they can still read the item, saving, email) is shared.
const RULES: { [T in DomainEventType]?: Rule<T> } = {
	"issue.assigned": async (event) => {
		const { newValue } = event.payload;
		if (!newValue) return [];
		return [
			{
				type: "assigned",
				userIds: [newValue],
				issueId: event.entityId,
				projectId: event.payload.projectId,
				commentId: null,
				title: event.payload.title,
			},
		];
	},

	"comment.created": async (event) => {
		const { issueId } = event.payload;
		const comment = (
			await sql`SELECT * FROM comment WHERE id = ${event.entityId}`
		)[0] as tables["comment"] | undefined;
		const issue = (
			await sql`SELECT * FROM issue WHERE id = ${issueId} AND deletedAt IS NULL`
		)[0] as tables["issue"] | undefined;
		if (!comment || !issue) return [];

		const draft = {
			issueId,
			projectId: issue.projectId,
			commentId: comment.id,
			title: issue.title,
		};
		const repliedTo = comment.replyToId
			? ((
					await sql`SELECT authorId FROM comment WHERE id = ${comment.replyToId}`
				)[0] as Pick<tables["comment"], "authorId"> | undefined)
			: undefined;
		return [
			{ ...draft, type: "mention", userIds: mentionedUserIds(comment.body) },
			{
				...draft,
				type: "reply",
				userIds: repliedTo?.authorId ? [repliedTo.authorId] : [],
			},
			{ ...draft, type: "comment", userIds: await watcherIds(issueId) },
		];
	},

	// Only people the edit mentions for the first time: the rest were told when
	// they were first mentioned, and watchers don't hear about rewording.
	"comment.updated": async (event) => {
		const { issueId, addedMentions } = event.payload;
		if (addedMentions.length === 0) return [];
		return [
			{
				type: "mention",
				userIds: addedMentions,
				issueId,
				projectId: event.payload.projectId,
				commentId: event.entityId,
				title: event.payload.title,
			},
		];
	},

	// A description notifies the people it mentions when the item is created,
	// and later only the ones an edit mentions for the first time.
	"issue.created": async (event) =>
		"addedMentions" in event.payload
			? descriptionMentions(event.entityId, event.payload)
			: [],

	"issue.updated": async (event) =>
		event.payload.field === "description" && "addedMentions" in event.payload
			? descriptionMentions(event.entityId, event.payload)
			: [],

	// Approvers hear first, and as approvers, when the item enters a state that
	// needs their sign-off. Watchers hear about the move.
	"issue.status_changed": async (event) => [
		...(await approvalRequests(event.entityId, event.payload)),
		{
			type: "status_changed",
			userIds: await watcherIds(event.entityId),
			issueId: event.entityId,
			projectId: event.payload.projectId,
			commentId: null,
			title: event.payload.title,
		},
	],
};

async function approvalRequests(
	issueId: string,
	payload: { projectId: string; title: string; newValue: string },
): Promise<Draft[]> {
	const rule = await approvalRuleOf(payload.newValue);
	if (!rule) return [];
	const project = (
		await sql`SELECT spaceId FROM project WHERE id = ${payload.projectId}`
	)[0] as Pick<tables["project"], "spaceId"> | undefined;
	if (!project) return [];
	return [
		{
			type: "approval_requested",
			userIds: await approverIdsOf(rule, project.spaceId),
			issueId,
			projectId: payload.projectId,
			commentId: null,
			title: payload.title,
		},
	];
}

function descriptionMentions(
	issueId: string,
	payload: { projectId: string; title: string; addedMentions: string[] },
): Draft[] {
	if (payload.addedMentions.length === 0) return [];
	return [
		{
			type: "mention",
			userIds: payload.addedMentions,
			issueId,
			projectId: payload.projectId,
			commentId: null,
			title: payload.title,
		},
	];
}

type Recipient = Pick<tables["auth_user"], "id" | "email">;

// The ones who can read the project, in one query however many are asked about.
// Needs a place in the workspace as well as in the project, so an instance admin
// who isn't in a workspace isn't told about what happens there.
export async function readers(userIds: string[], projectId: string) {
	if (userIds.length === 0) return [];
	const rows = (await sql`
		SELECT
			u.id,
			u.email,
			u.role AS instanceRole,
			projectMember.role AS projectRole
		FROM auth_user u
		JOIN project p ON p.id = ${projectId}
		JOIN workspace w ON w.id = p.workspaceId
		JOIN auth_space_member workspaceMember
			ON workspaceMember.spaceId = w.spaceId AND workspaceMember.userId = u.id
		LEFT JOIN auth_space_member projectMember
			ON projectMember.spaceId = p.spaceId AND projectMember.userId = u.id
		WHERE u.id IN ${sql(userIds)}
	`) as (Recipient & {
		instanceRole: tables["auth_user"]["role"];
		projectRole: tables["auth_space_member"]["role"] | null;
	})[];
	return rows
		.filter(
			(row) =>
				row.instanceRole === "admin" ||
				(row.projectRole !== null &&
					roleHasPermission(row.projectRole, "space:read")),
		)
		.map(({ id, email }): Recipient => ({ id, email }));
}

export function describe(
	type: NotificationType,
	actorName: string,
	title: string,
) {
	switch (type) {
		case "assigned":
			return `${actorName} assigned you "${title}"`;
		case "mention":
			return `${actorName} mentioned you on "${title}"`;
		case "reply":
			return `${actorName} replied to your comment on "${title}"`;
		case "comment":
			return `${actorName} commented on "${title}"`;
		case "status_changed":
			return `${actorName} changed the state of "${title}"`;
		case "due_soon":
			return `"${title}" is due soon`;
		case "intake_report":
			return `${actorName} sent the report "${title}"`;
		case "automation":
			return `${actorName} notified you about "${title}"`;
		case "approval_requested":
			return `${actorName} asks for your approval on "${title}"`;
	}
}

function forgeLoginOf(event: DomainEvent) {
	const login =
		"githubLogin" in event.payload ? event.payload.githubLogin : null;
	return typeof login === "string" && login !== "" ? login : null;
}

// An automation rule's change has no smelp actor either, and reads as the rule.
function automationActorOf(event: DomainEvent) {
	return "automation" in event.payload
		? `Automation: ${event.payload.automation.ruleName}`
		: null;
}

// Tests wait on this instead of guessing how long the work takes.
const inFlight = new Set<Promise<unknown>>();
export function track<T>(work: Promise<T>) {
	inFlight.add(work);
	const done = () => inFlight.delete(work);
	work.then(done, done);
	return work;
}
export async function notificationsIdle() {
	while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}

// Each statement stays well under SQLite's limit on bound values.
const ROWS_PER_INSERT = 1000;

async function notify(event: DomainEvent) {
	const rule = RULES[event.type] as
		| ((event: DomainEvent) => Promise<Draft[]>)
		| undefined;
	if (!rule) return;

	const drafts = await rule(event);
	const actor = (
		await sql`SELECT displayName FROM auth_user WHERE id = ${event.actorId}`
	)[0] as Pick<tables["auth_user"], "displayName"> | undefined;
	// A forge webhook (GitHub, Gitea, Forgejo or GitLab) acts with no smelp
	// actor, but says whose pull request it was.
	const actorLogin =
		event.actorId === null
			? (forgeLoginOf(event) ?? automationActorOf(event))
			: null;
	const actorName = actor?.displayName ?? actorLogin ?? "Someone";

	await deliver(drafts, {
		workspaceId: event.workspaceId,
		actorId: event.actorId,
		actorLogin,
		actorName,
	});
}

// Who or what a batch of drafts comes from. A scheduled reminder has no actor.
export type Origin = {
	workspaceId: string;
	actorId: string | null;
	actorLogin: string | null;
	actorName: string;
};

/**
 * Tells the drafts' people, through the channels each chose, if they can still
 * read the item. Nobody hears about their own action, or twice for one batch.
 */
export async function deliver(drafts: Draft[], origin: Origin) {
	const { workspaceId, actorId, actorLogin, actorName } = origin;
	const told = new Set([actorId]);
	const deliveries: { draft: Draft; recipients: Recipient[] }[] = [];
	for (const draft of drafts) {
		const userIds = [...new Set(draft.userIds)].filter((id) => !told.has(id));
		for (const id of userIds) told.add(id);
		const recipients = await readers(userIds, draft.projectId);
		if (recipients.length > 0) deliveries.push({ draft, recipients });
	}

	// Each person picks, per kind of notification, which channels it reaches.
	const preferences = await preferencesOf(
		deliveries.flatMap(({ recipients }) => recipients.map(({ id }) => id)),
	);
	const wanting = (
		recipients: Recipient[],
		type: NotificationType,
		channel: NotificationChannel,
	) =>
		recipients.filter(
			(recipient) => preferences.get(recipient.id)?.[type][channel],
		);

	const now = Date.now();
	const rows = deliveries.flatMap(({ draft, recipients }) =>
		wanting(recipients, draft.type, "inbox").map((recipient) => ({
			id: crypto.randomUUID(),
			userId: recipient.id,
			workspaceId,
			type: draft.type,
			actorId,
			actorLogin,
			issueId: draft.issueId,
			projectId: draft.projectId,
			commentId: draft.commentId,
			title: draft.title,
			createdAt: now,
			readAt: null,
		})),
	);
	// One row per person per item. A newer event refreshes it and makes it
	// unread again, and an unread row keeps the stronger of the two reasons,
	// along with who gave it and the comment it is about.
	for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
		await sql`
			INSERT INTO notification ${sql(rows.slice(i, i + ROWS_PER_INSERT))}
			ON CONFLICT (userId, issueId) DO UPDATE SET
				type = CASE
					WHEN notification.readAt IS NULL AND (
						CASE notification.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 WHEN 'comment' THEN 1 WHEN 'status_changed' THEN 1 END
					) > (
						CASE excluded.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 WHEN 'comment' THEN 1 WHEN 'status_changed' THEN 1 END
					) THEN notification.type
					ELSE excluded.type
				END,
				actorId = CASE
					WHEN notification.readAt IS NULL AND (
						CASE notification.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 WHEN 'comment' THEN 1 WHEN 'status_changed' THEN 1 END
					) > (
						CASE excluded.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 WHEN 'comment' THEN 1 WHEN 'status_changed' THEN 1 END
					) THEN notification.actorId
					ELSE excluded.actorId
				END,
				actorLogin = CASE
					WHEN notification.readAt IS NULL AND (
						CASE notification.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 WHEN 'comment' THEN 1 WHEN 'status_changed' THEN 1 END
					) > (
						CASE excluded.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 WHEN 'comment' THEN 1 WHEN 'status_changed' THEN 1 END
					) THEN notification.actorLogin
					ELSE excluded.actorLogin
				END,
				commentId = CASE
					WHEN notification.readAt IS NULL AND (
						CASE notification.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 WHEN 'comment' THEN 1 WHEN 'status_changed' THEN 1 END
					) > (
						CASE excluded.type WHEN 'mention' THEN 3 WHEN 'assigned' THEN 2 WHEN 'approval_requested' THEN 2 WHEN 'reply' THEN 2 WHEN 'due_soon' THEN 2 WHEN 'automation' THEN 2 WHEN 'comment' THEN 1 WHEN 'status_changed' THEN 1 END
					) THEN notification.commentId
					ELSE excluded.commentId
				END,
				title = excluded.title,
				createdAt = excluded.createdAt,
				readAt = NULL
		`;
	}

	for (const { draft, recipients } of deliveries) {
		const to = wanting(recipients, draft.type, "email");
		const held = await holdForDigest(
			to.map(({ id }) => id),
			{
				issueId: draft.issueId,
				workspaceId,
				projectId: draft.projectId,
				type: draft.type,
				actorId,
				actorLogin,
			},
		);
		const immediate = to.filter(({ id }) => !held.has(id));
		if (immediate.length > 0)
			track(emailAbout(immediate, draft, workspaceId, actorName));
	}

	const pushes = deliveries.flatMap(({ draft, recipients }) =>
		wanting(recipients, draft.type, "push").map(({ id }) => ({
			userId: id,
			draft,
		})),
	);
	if (pushes.length > 0) track(pushAbout(pushes, workspaceId, actorName));
}

// The comment a notification is about, as plain text, cut to length.
async function excerptOf(draft: Draft, length: number) {
	if (!draft.commentId) return undefined;
	const comment = (
		await sql`SELECT body FROM comment WHERE id = ${draft.commentId}`
	)[0] as Pick<tables["comment"], "body"> | undefined;
	if (!comment) return undefined;
	return (await readableBody(comment.body, draft.projectId)).slice(0, length);
}

async function pushAbout(
	pushes: { userId: string; draft: Draft }[],
	workspaceId: string,
	actorName: string,
) {
	try {
		// Drafts of one event share their comment, so it's read once.
		const excerpts = new Map<string, Promise<string | undefined>>();
		const excerptFor = (draft: Draft) => {
			if (!draft.commentId) return undefined;
			let excerpt = excerpts.get(draft.commentId);
			if (!excerpt) {
				excerpt = excerptOf(draft, 200);
				excerpts.set(draft.commentId, excerpt);
			}
			return excerpt;
		};
		await pushTo(
			await Promise.all(
				pushes.map(async ({ userId, draft }) => ({
					userId,
					message: {
						title: describe(draft.type, actorName, draft.title),
						body: await excerptFor(draft),
						url: `/${workspaceId}/browse/${draft.issueId}${
							draft.commentId
								? `?comment=${encodeURIComponent(draft.commentId)}`
								: ""
						}`,
						tag: draft.issueId,
					},
				})),
			),
		);
	} catch (error) {
		utils.logger.error(
			`Couldn't push a notification: ${error instanceof Error ? error.message : error}`,
		);
	}
}

// At most this many emails per person per hour. Extras are dropped quietly: the
// inbox still has them.
const emailsPerUser = new RateLimiter(20, 60 * 60 * 1000);

// One at a time, so a burst of events doesn't open a pile of SMTP connections.
let sending: Promise<unknown> = Promise.resolve();

/**
 * Emails each recipient who is under the hourly cap, one message at a time.
 * A slow or broken mail server never holds up or fails the request that caused
 * the notification, and nothing here throws.
 */
export async function emailEach(
	recipients: Recipient[],
	write: (recipient: Recipient) => Promise<unknown>,
) {
	try {
		if (!isMailEnabled()) return;
		const to = recipients.filter(
			(recipient) => emailsPerUser.consume(recipient.id).allowed,
		);
		await Promise.all(
			to.map(async (recipient) => {
				const send = sending.then(() => write(recipient));
				sending = send.catch(() => {});
				try {
					await send;
				} catch (error) {
					logEmailFailure(error);
				}
			}),
		);
	} catch (error) {
		logEmailFailure(error);
	}
}

async function emailAbout(
	recipients: Recipient[],
	draft: Draft,
	workspaceId: string,
	actorName: string,
) {
	try {
		const excerpt = isMailEnabled() ? await excerptOf(draft, 500) : undefined;
		const summary = describe(draft.type, actorName, draft.title);
		await emailEach(recipients, (recipient) =>
			sendNotificationEmail({
				to: recipient.email,
				workspaceId,
				issueId: draft.issueId,
				commentId: draft.commentId,
				summary,
				actorName,
				excerpt,
			}),
		);
	} catch (error) {
		logEmailFailure(error);
	}
}

function logEmailFailure(error: unknown) {
	utils.logger.error(
		`Couldn't email a notification: ${error instanceof Error ? error.message : error}`,
	);
}

// Mentions read as the current name of the member they point at, never as the
// name typed into them.
async function readableBody(body: string, projectId: string) {
	const ids = mentionedUserIds(body);
	if (ids.length === 0) return plainMentions(body, new Map());
	const members = (await sql`
		SELECT u.id, u.displayName FROM auth_user u
		JOIN project p ON p.id = ${projectId}
		JOIN auth_space_member m ON m.spaceId = p.spaceId AND m.userId = u.id
		WHERE u.id IN ${sql(ids)}
	`) as Pick<tables["auth_user"], "id" | "displayName">[];
	return plainMentions(
		body,
		new Map(members.map((member) => [member.id, member.displayName])),
	);
}

eventBus.onAny((event) =>
	track(
		notify(event).catch((error) => {
			utils.logger.error(
				`Couldn't create notifications: ${error instanceof Error ? error.message : error}`,
			);
		}),
	),
);
