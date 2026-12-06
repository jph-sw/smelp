import {
	DB,
	type ForgeProvider,
	type tables,
	type WebhookFormat,
} from "@smelp/db";
import { plainMentions } from "./mentions";

const sql = new DB().sqlite;

export const WEBHOOK_FORMATS = [
	"json",
	"slack",
	"discord",
	"mattermost",
	"ntfy",
] as const satisfies readonly WebhookFormat[];

/** What a chat webhook is sent unless someone picks otherwise. */
export const CHAT_DEFAULT_EVENTS = [
	"issue.created",
	"issue.status_changed",
	"comment.created",
] as const;

/** The stored event, as eventBody in webhooks.ts writes it. */
export type StoredEvent = {
	type: string;
	workspaceId: string;
	actorId: string | null;
	entityId: string;
	payload: Record<string, unknown>;
};

/**
 * One line saying who did what to which item: "Ana moved SMELP-12 from Todo to
 * In Progress". Each service renders it in its own markup, linking the item.
 */
export type ChatMessage = {
	actor: string;
	action: string;
	item: { key: string; title: string; url: string | null } | null;
	detail: string;
	excerpt: string | null;
};

const TITLE_MAX = 150;
const EXCERPT_MAX = 300;

const clip = (text: string, max: number) => {
	const oneLine = text.replace(/\s+/g, " ").trim();
	return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
};

async function userNames(ids: string[]) {
	if (ids.length === 0) return new Map<string, string>();
	const rows = (await sql`
		SELECT id, displayName, fullName FROM auth_user WHERE id IN ${sql(ids)}
	`) as Pick<tables["auth_user"], "id" | "displayName" | "fullName">[];
	return new Map(rows.map((row) => [row.id, row.displayName || row.fullName]));
}

async function commentExcerpt(commentId: string) {
	const comment = (
		await sql`SELECT body FROM comment WHERE id = ${commentId}`
	)[0] as { body: string } | undefined;
	if (!comment) return null;
	const ids = [...comment.body.matchAll(/\]\(user:([a-z0-9]{8,64})\)/g)].map(
		(match) => match[1] as string,
	);
	return clip(plainMentions(comment.body, await userNames(ids)), EXCERPT_MAX);
}

const text = (value: unknown) => (typeof value === "string" ? value : null);
const quoted = (value: unknown) => {
	const name = text(value);
	return name ? `"${name}"` : "";
};

// What each forge calls itself and a pull request, and what goes before its
// number. Events from before forges were named are GitHub's.
const FORGES: Record<
	ForgeProvider,
	{ name: string; pullRequest: string; prefix: string }
> = {
	github: { name: "GitHub", pullRequest: "pull request", prefix: "#" },
	gitea: { name: "Gitea or Forgejo", pullRequest: "pull request", prefix: "#" },
	gitlab: { name: "GitLab", pullRequest: "merge request", prefix: "!" },
};
const forgeOf = (payload: Record<string, unknown>) =>
	FORGES[payload.provider as ForgeProvider] ?? FORGES.github;

const pullRequest = (p: Record<string, unknown>, number: unknown) => {
	const forge = forgeOf(p);
	return `${forge.pullRequest} ${text(p.repo)}${forge.prefix}${text(number)}`;
};

// The verb and what follows the item's key, for each event a webhook can get.
function describe(event: StoredEvent): Pick<ChatMessage, "action" | "detail"> {
	const p = event.payload;
	const field = text(p.field);
	switch (event.type) {
		case "issue.created":
			return { action: "created", detail: "" };
		case "issue.status_changed": {
			const from = text(p.oldName);
			const to = text(p.newName);
			return {
				action: "moved",
				detail: [from && `from ${from}`, to && `to ${to}`]
					.filter(Boolean)
					.join(" "),
			};
		}
		case "issue.assigned": {
			const to = text(p.newName);
			if (p.newValue === null) return { action: "unassigned", detail: "" };
			return { action: "assigned", detail: to ? `to ${to}` : "" };
		}
		case "issue.updated": {
			if (field === "title") return { action: "renamed", detail: "" };
			if (field === "description") {
				return { action: "edited the description of", detail: "" };
			}
			if (field === "parent") {
				return p.newValue
					? { action: "put", detail: `under ${text(p.newValue)}` }
					: { action: "took", detail: "out of its parent" };
			}
			if (field === "cycle" || field === "module") {
				return p.newValue
					? { action: "added", detail: `to the ${field} ${quoted(p.newValue)}` }
					: { action: "took", detail: `out of its ${field}` };
			}
			const label = field === "dueDate" ? "due date" : (field ?? "details");
			const to = text(p.newValue);
			return {
				action: `changed the ${label} of`,
				detail: to ? `to ${field === "estimate" ? `${to} points` : to}` : "",
			};
		}
		case "issue.deleted":
			return { action: "deleted", detail: "" };
		case "issue.restored":
			return { action: "restored", detail: "from the trash" };
		case "issue.moved":
			return { action: "moved", detail: `here from ${text(p.oldValue)}` };
		case "issue.label_added":
			return { action: `added the label ${quoted(p.newValue)} to`, detail: "" };
		case "issue.label_removed":
			return {
				action: `removed the label ${quoted(p.oldValue)} from`,
				detail: "",
			};
		case "issue.custom_field_changed": {
			const name = quoted(p.fieldName) || "a field";
			if (p.reason === "moved") {
				return { action: `dropped ${name} from`, detail: "in the move" };
			}
			const to = text(p.newValue);
			if (to === null) return { action: `cleared ${name} on`, detail: "" };
			if (p.fieldType === "checkbox") {
				return {
					action: `${p.newRaw === true ? "checked" : "unchecked"} ${name} on`,
					detail: "",
				};
			}
			return { action: `set ${name} on`, detail: `to ${to}` };
		}
		case "issue.relation_added":
			return {
				action: `added a ${quoted(p.newValue).replace(/_/g, " ")} relation to`,
				detail: "",
			};
		case "issue.relation_removed":
			return {
				action: `removed a ${quoted(p.oldValue).replace(/_/g, " ")} relation from`,
				detail: "",
			};
		case "issue.link_added":
			return { action: "added a link to", detail: quoted(p.newValue) };
		case "issue.link_updated":
			return { action: "edited a link on", detail: quoted(p.newValue) };
		case "issue.link_removed":
			return { action: "removed a link from", detail: quoted(p.oldValue) };
		case "issue.attachment_added":
			return { action: `attached ${quoted(p.newValue)} to`, detail: "" };
		case "issue.attachment_removed":
			return { action: `removed ${quoted(p.oldValue)} from`, detail: "" };
		case "issue.pull_request_linked":
			return {
				action: `linked ${pullRequest(p, p.newValue)} to`,
				detail: "",
			};
		case "issue.pull_request_merged":
			return {
				action: `merged ${pullRequest(p, p.newValue)} for`,
				detail: "",
			};
		case "issue.pull_request_unlinked":
			return {
				action: `unlinked ${pullRequest(p, p.oldValue)} from`,
				detail: "",
			};
		case "issue.release_added":
		case "issue.release_removed": {
			const kind =
				field === "affectsRelease" ? "affected release" : "fix release";
			if (event.type === "issue.release_added") {
				return {
					action: `added the ${kind} ${quoted(p.newValue)} to`,
					detail: "",
				};
			}
			const name = quoted(p.oldValue);
			if (p.reason === "deleted") {
				return {
					action: `deleted the release ${name}, taking it off`,
					detail: "",
				};
			}
			if (p.reason === "moved") {
				return {
					action: `dropped the ${kind} ${name} from`,
					detail: "in the move",
				};
			}
			return { action: `removed the ${kind} ${name} from`, detail: "" };
		}
		case "comment.created":
			return { action: "commented on", detail: "" };
		case "comment.updated":
			return { action: "edited a comment on", detail: "" };
		case "automation.rule_ran":
			return { action: "ran on", detail: "" };
		default:
			return { action: `did ${event.type} on`, detail: "" };
	}
}

/** Reads an event as a short chat message, with names looked up as they are now. */
export async function chatMessage(
	event: StoredEvent,
	appUrl: string,
): Promise<ChatMessage> {
	const isComment = event.type.startsWith("comment.");
	const key = isComment
		? (text(event.payload.issueId) ?? event.entityId)
		: event.entityId;
	const names = await userNames(event.actorId ? [event.actorId] : []);
	if (event.type === "intake_report.created")
		return reportMessage(event, appUrl, names);
	if (event.type === "release.released")
		return releaseMessage(event, appUrl, names);
	const githubLogin = text(event.payload.githubLogin);
	const automation = event.payload.automation as
		| { ruleName?: unknown }
		| undefined;
	const ruleName = text(automation?.ruleName);
	const actor =
		(event.actorId && names.get(event.actorId)) ||
		(githubLogin
			? `${githubLogin} on ${forgeOf(event.payload).name}`
			: ruleName
				? `Automation: ${ruleName}`
				: event.actorId
					? "Someone"
					: "smelp");
	const search =
		event.type === "comment.created"
			? `?comment=${encodeURIComponent(event.entityId)}`
			: "";
	const url =
		event.type === "issue.deleted"
			? null
			: `${appUrl}/${encodeURIComponent(event.workspaceId)}/browse/${encodeURIComponent(key)}${search}`;
	return {
		actor,
		...describe(event),
		item: {
			key,
			title: clip(text(event.payload.title) ?? "", TITLE_MAX),
			url,
		},
		excerpt:
			event.type === "comment.created"
				? await commentExcerpt(event.entityId)
				: null,
	};
}

// "Ana sent the report Login fails on Safari to Website", linking the triage
// queue: a report has no key or page of its own until someone accepts it.
function reportMessage(
	event: StoredEvent,
	appUrl: string,
	names: Map<string, string>,
): ChatMessage {
	const projectId = text(event.payload.projectId) ?? "";
	const projectName = text(event.payload.projectName);
	return {
		actor: event.actorId
			? (names.get(event.actorId) ?? "Someone")
			: "A visitor",
		action: "sent the report",
		item: {
			key: clip(text(event.payload.title) ?? "", TITLE_MAX),
			title: "",
			url: `${appUrl}/${encodeURIComponent(event.workspaceId)}/projects/${encodeURIComponent(projectId)}#triage`,
		},
		detail: projectName ? `to ${projectName}` : "",
		excerpt: null,
	};
}

// "Ana released 2.4 in Website", linking the project's releases: the release
// is named in place of an item key.
function releaseMessage(
	event: StoredEvent,
	appUrl: string,
	names: Map<string, string>,
): ChatMessage {
	const projectId = text(event.payload.projectId) ?? "";
	const projectName = text(event.payload.projectName);
	return {
		actor: (event.actorId && names.get(event.actorId)) || "Someone",
		action: "released",
		item: {
			key: clip(text(event.payload.name) ?? "", TITLE_MAX),
			title: "",
			url: `${appUrl}/${encodeURIComponent(event.workspaceId)}/projects/${encodeURIComponent(projectId)}/releases`,
		},
		detail: projectName ? `in ${projectName}` : "",
		excerpt: null,
	};
}

/** What "Send test message" posts, so people see the webhook reaches the room. */
export const testMessage = (actor: string): ChatMessage => ({
	actor,
	action: "connected this webhook to smelp.",
	item: null,
	detail: "Work item updates will show up here.",
	excerpt: null,
});

const plainSentence = (message: ChatMessage) =>
	[message.actor, message.action, message.item?.key, message.detail]
		.filter(Boolean)
		.join(" ");

const itemLabel = (item: NonNullable<ChatMessage["item"]>) =>
	item.title ? `${item.key} ${item.title}` : item.key;

// Slack's mrkdwn only needs &, < and > escaped; | would end a link's text.
const slackEscape = (value: string) =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Markdown as Discord and Mattermost read it. Breaking up @ keeps an item title
// like "@channel" from pinging a whole room.
const markdownEscape = (value: string) =>
	value.replace(/[\\`*_~[\]()#>|<]/g, "\\$&").replace(/@/g, "@\u200b");

const quote = (excerpt: string, escapeText: (value: string) => string) =>
	`\n>${escapeText(excerpt)}`;

function slackText(message: ChatMessage) {
	const { item } = message;
	const itemText = item
		? item.url
			? `<${item.url}|${slackEscape(itemLabel(item)).replace(/\|/g, "∣")}>`
			: `*${slackEscape(itemLabel(item))}*`
		: null;
	return (
		[
			`*${slackEscape(message.actor)}*`,
			slackEscape(message.action),
			itemText,
			slackEscape(message.detail),
		]
			.filter(Boolean)
			.join(" ") + (message.excerpt ? quote(message.excerpt, slackEscape) : "")
	);
}

function mattermostText(message: ChatMessage) {
	const { item } = message;
	const label = item ? markdownEscape(itemLabel(item)) : null;
	const itemText = item
		? item.url
			? `[${label}](${item.url})`
			: `**${label}**`
		: null;
	return (
		[
			`**${markdownEscape(message.actor)}**`,
			markdownEscape(message.action),
			itemText,
			markdownEscape(message.detail),
		]
			.filter(Boolean)
			.join(" ") +
		(message.excerpt ? quote(message.excerpt, markdownEscape) : "")
	);
}

// smelp's accent, as Discord wants it: a number.
const DISCORD_COLOR = 0x6366f1;

function discordBody(message: ChatMessage) {
	const { item } = message;
	const description =
		[
			`**${markdownEscape(message.actor)}**`,
			markdownEscape(message.action),
			item ? markdownEscape(item.key) : null,
			markdownEscape(message.detail),
		]
			.filter(Boolean)
			.join(" ") +
		(message.excerpt ? quote(message.excerpt, markdownEscape) : "");
	return {
		allowed_mentions: { parse: [] },
		embeds: [
			{
				title: item ? itemLabel(item) : "smelp",
				...(item?.url ? { url: item.url } : {}),
				description,
				color: DISCORD_COLOR,
			},
		],
	};
}

/** The URL and body that post a message to a chat service's incoming webhook. */
export function chatRequest(
	format: Exclude<WebhookFormat, "json">,
	url: string,
	message: ChatMessage,
): { url: string; contentType: string; body: string } {
	const json = (body: unknown) => ({
		url,
		contentType: "application/json",
		body: JSON.stringify(body),
	});
	switch (format) {
		case "slack": {
			const text = slackText(message);
			return json({
				text: plainSentence(message),
				blocks: [{ type: "section", text: { type: "mrkdwn", text } }],
			});
		}
		case "mattermost":
			return json({ text: mattermostText(message) });
		case "discord":
			return json(discordBody(message));
		case "ntfy": {
			// ntfy takes the title and click URL as query parameters, which keeps
			// non-ASCII titles intact where headers wouldn't.
			const target = new URL(url);
			target.searchParams.set(
				"title",
				message.item ? itemLabel(message.item) : "smelp",
			);
			if (message.item?.url) target.searchParams.set("click", message.item.url);
			return {
				url: target.toString(),
				contentType: "text/plain; charset=utf-8",
				body:
					plainSentence(message) +
					(message.excerpt ? `\n\n${message.excerpt}` : ""),
			};
		}
	}
}
