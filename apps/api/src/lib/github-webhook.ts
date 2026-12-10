import { DB, type ForgeProvider, type tables } from "@smelp/db";
import { type DomainEvent, eventBus } from "@smelp/events";
import { freezeCompleted } from "./cycle-snapshot";
import { giteaEvent, giteaSignatureMatches, parseGiteaDelivery } from "./gitea";
import {
	closingKeys,
	type Delivery,
	type GithubRef,
	issueKeys,
	parseDelivery,
	pullRequestMilestones,
	signatureMatches,
} from "./github";
import { parseGitlabDelivery, tokenMatches } from "./gitlab";
import { RateLimiter } from "./rate-limit";
import { readBody } from "./read-body";
import { tryLeaveState } from "./workflow-approval";
import { fieldsToEnterRefusal } from "./workflow-required-fields";
import { moveRefusal } from "./workflow-transitions";

const sql = new DB().sqlite;

export const MAX_DELIVERY_BYTES = 1024 * 1024;

// Bun's SQLite driver fails a statement with 65,536 or more bound values, and a
// 1 MB delivery can name over twice as many keys.
const KEYS_PER_QUERY = 1000;

// A forge sends a burst for a busy push, but nothing near this. Only signed
// deliveries count, so a stranger can't use up a connection's allowance.
const deliveriesByConnection = new RateLimiter(300, 60 * 1000);

const reply = (status: number, text: string) =>
	new Response(text, { status, headers: { "content-type": "text/plain" } });

// Forges send JSON, or a form with the JSON in "payload" when the webhook's
// content type is left at application/x-www-form-urlencoded.
function parsePayload(request: Request, body: Uint8Array): unknown {
	const text = new TextDecoder().decode(body);
	const isForm = request.headers
		.get("content-type")
		?.startsWith("application/x-www-form-urlencoded");
	return JSON.parse(
		isForm ? (new URLSearchParams(text).get("payload") ?? "") : text,
	);
}

type LinkedIssue = Pick<
	tables["issue"],
	"id" | "workspaceId" | "projectId" | "title"
>;

// A pull request's title, body and branch can be edited, so the items it no
// longer names lose their link to it. Branches and commits can't lose a key.
async function unlinkPullRequest(
	tx: typeof sql,
	projectId: string,
	provider: ForgeProvider,
	delivery: Delivery,
	ref: GithubRef,
	keys: string[],
): Promise<DomainEvent[]> {
	if (ref.kind !== "pull_request") return [];
	const stale = (await tx`
		SELECT r.id, i.id AS issueId, i.workspaceId, i.projectId, i.title
		FROM issue_github_ref r JOIN issue i ON i.id = r.issueId
		WHERE i.projectId = ${projectId} AND r.repo = ${delivery.repo}
			AND i.deletedAt IS NULL
			AND r.kind = 'pull_request' AND r.ref = ${ref.ref}
	`) as (LinkedIssue & { issueId: string })[];

	const events: DomainEvent[] = [];
	for (const link of stale) {
		if (keys.includes(link.issueId)) continue;
		await tx`DELETE FROM issue_github_ref WHERE id = ${link.id}`;
		events.push({
			type: "issue.pull_request_unlinked",
			entityId: link.issueId,
			workspaceId: link.workspaceId,
			actorId: null,
			payload: {
				projectId: link.projectId,
				title: link.title,
				field: "pull_request",
				oldValue: ref.ref,
				newValue: null,
				repo: delivery.repo,
				provider,
				githubLogin: delivery.sender,
			},
		});
	}
	return events;
}

type Connection = Pick<
	tables["project_github_repo"],
	"projectId" | "repo" | "secret" | "openedStateId" | "mergedStateId"
>;

// Which state rule a pull request's milestone asks for on one item.
type Move = { issue: LinkedIssue; rule: "opened" | "merged" };

// Each ref is stored once per item it names, so a redelivery or an edited pull
// request updates the row instead of adding one. Returns the moves the pull
// requests' milestones ask for.
async function linkRefs(
	projectId: string,
	provider: ForgeProvider,
	delivery: Delivery,
) {
	const keysByRef = delivery.refs.map((ref) => issueKeys(ref.text, projectId));
	const keys = [...new Set(keysByRef.flat())];
	const moves: Move[] = [];
	const hasPullRequest = delivery.refs.some(
		(ref) => ref.kind === "pull_request",
	);
	if (keys.length === 0 && !hasPullRequest) return moves;

	const issueById = new Map<string, LinkedIssue>();
	for (let start = 0; start < keys.length; start += KEYS_PER_QUERY) {
		const chunk = keys.slice(start, start + KEYS_PER_QUERY);
		const issues = (await sql`
			SELECT id, workspaceId, projectId, title FROM issue
			WHERE projectId = ${projectId} AND id IN ${sql(chunk)}
				AND deletedAt IS NULL
		`) as LinkedIssue[];
		for (const issue of issues) issueById.set(issue.id, issue);
	}

	const events: DomainEvent[] = [];
	const now = Date.now();
	await sql.begin(async (tx) => {
		for (const [index, ref] of delivery.refs.entries()) {
			events.push(
				...(await unlinkPullRequest(
					tx,
					projectId,
					provider,
					delivery,
					ref,
					keysByRef[index] ?? [],
				)),
			);
			for (const key of keysByRef[index] ?? []) {
				const issue = issueById.get(key);
				if (!issue) continue;

				const existing = (
					await tx`
					SELECT state FROM issue_github_ref
					WHERE issueId = ${issue.id} AND repo = ${delivery.repo}
						AND kind = ${ref.kind} AND ref = ${ref.ref}
				`
				)[0] as Pick<tables["issue_github_ref"], "state"> | undefined;

				await tx`
					INSERT INTO issue_github_ref (
						id, issueId, provider, repo, kind, ref, title, url, state, author,
						createdAt, updatedAt
					) VALUES (
						${crypto.randomUUID()}, ${issue.id}, ${provider}, ${delivery.repo}, ${ref.kind},
						${ref.ref}, ${ref.title}, ${ref.url}, ${ref.state}, ${ref.author},
						${now}, ${now}
					)
					ON CONFLICT (issueId, repo, kind, ref) DO UPDATE SET
						provider = excluded.provider,
						title = excluded.title,
						url = excluded.url,
						state = excluded.state,
						author = COALESCE(excluded.author, issue_github_ref.author),
						updatedAt = excluded.updatedAt
				`;

				for (const milestone of pullRequestMilestones(ref, existing?.state)) {
					if (milestone === "linked" && ref.state === "open") {
						moves.push({ issue, rule: "opened" });
					}
					if (
						milestone === "merged" &&
						closingKeys(ref.text, projectId).includes(issue.id)
					) {
						moves.push({ issue, rule: "merged" });
					}
					events.push({
						type:
							milestone === "linked"
								? "issue.pull_request_linked"
								: "issue.pull_request_merged",
						entityId: issue.id,
						workspaceId: issue.workspaceId,
						actorId: null,
						payload: {
							projectId: issue.projectId,
							title: issue.title,
							field: "pull_request",
							oldValue: null,
							newValue: ref.ref,
							repo: delivery.repo,
							provider,
							githubLogin: delivery.sender,
						},
					});
				}
			}
		}
	});
	for (const event of events) eventBus.emit(event);
	return moves;
}

type ItemState = tables["issue"] & {
	group: tables["state"]["group"] | null;
};

// An opened pull request only starts items nobody has started, and a merge
// leaves items that are already complete alone, so a rule never moves an item
// back.
const ruleApplies = (rule: Move["rule"], group: string | null) =>
	rule === "opened"
		? group === "backlog" || group === "unstarted"
		: group !== "completed";

async function moveByRules(
	connection: Connection,
	moves: Move[],
	provider: ForgeProvider,
	githubLogin: string | null,
) {
	for (const { issue, rule } of moves) {
		const target =
			rule === "opened" ? connection.openedStateId : connection.mergedStateId;
		if (target === null) continue;

		const moved = await sql.begin("IMMEDIATE", async (tx) => {
			const current = (
				await tx`
				SELECT i.*, s."group" AS "group"
				FROM issue i LEFT JOIN state s ON s.id = i.state
				WHERE i.id = ${issue.id}
			`
			)[0] as ItemState | undefined;
			const next = (
				await tx`
				SELECT id, name FROM state
				WHERE id = ${target} AND projectId = ${issue.projectId}
			`
			)[0] as Pick<tables["state"], "id" | "name"> | undefined;
			if (!current || !next || current.state === next.id) return null;
			if (!ruleApplies(rule, current.group)) return null;

			const old = (
				await tx`SELECT name FROM state WHERE id = ${current.state}`
			)[0] as Pick<tables["state"], "name"> | undefined;
			const from = { from: current.state, fromName: old?.name ?? null };
			// The project's allowed moves, required fields and approvals bind the
			// forge too: the item stays put, and its timeline says why.
			if (
				(await moveRefusal(tx, issue.projectId, current.state, next.id)) ||
				(await fieldsToEnterRefusal(tx, next.id, current)) ||
				(await tryLeaveState(tx, current, next.id))
			) {
				return { ...from, to: next, skipped: true };
			}

			await freezeCompleted(tx, [current.cycleId]);
			await tx`
				UPDATE issue SET state = ${next.id}, updatedAt = ${Date.now()}, updatedBy = NULL
				WHERE id = ${issue.id}
			`;
			return { ...from, to: next, skipped: false };
		});
		if (!moved) continue;

		const change = {
			entityId: issue.id,
			workspaceId: issue.workspaceId,
			actorId: null,
			payload: {
				projectId: issue.projectId,
				title: issue.title,
				field: "status" as const,
				oldValue: moved.from,
				newValue: moved.to.id,
				oldName: moved.fromName,
				newName: moved.to.name,
				provider,
				githubLogin,
			},
		};
		eventBus.emit(
			moved.skipped
				? { type: "issue.status_change_skipped", ...change }
				: { type: "issue.status_changed", ...change },
		);
	}
}

/** How a webhook endpoint reads one forge's deliveries. */
type Forge = {
	provider: ForgeProvider;
	signatureMatches: (
		secret: string,
		body: Uint8Array,
		headers: Headers,
	) => boolean;
	event: (headers: Headers) => string;
	parse: (event: string, payload: unknown) => Delivery | null;
};

const GITHUB: Forge = {
	provider: "github",
	signatureMatches: (secret, body, headers) =>
		signatureMatches(secret, body, headers.get("x-hub-signature-256")),
	event: (headers) => headers.get("x-github-event") ?? "",
	parse: parseDelivery,
};

const GITEA: Forge = {
	provider: "gitea",
	signatureMatches: giteaSignatureMatches,
	event: giteaEvent,
	parse: parseGiteaDelivery,
};

// GitLab sends the secret itself in a header rather than signing the body, and
// names the event in the payload's object_kind too.
const GITLAB: Forge = {
	provider: "gitlab",
	signatureMatches: (secret, _body, headers) =>
		tokenMatches(secret, headers.get("x-gitlab-token")),
	event: (headers) => headers.get("x-gitlab-event") ?? "",
	parse: (_event, payload) => parseGitlabDelivery(payload),
};

/** The address a connection's webhook posts to. */
export const webhookPath = (provider: ForgeProvider, connectionId: string) =>
	`/api/${provider}/webhook/${connectionId}`;

async function webhookResponse(
	request: Request,
	connectionId: string,
	forge: Forge,
) {
	if (request.method !== "POST") {
		return new Response("Method not allowed", {
			status: 405,
			headers: { Allow: "POST" },
		});
	}
	const body = await readBody(request, MAX_DELIVERY_BYTES);
	if (!body) return reply(413, "Payload too large");

	// A connection only answers at its own forge's address.
	const connection = (
		await sql`
		SELECT c.projectId, c.repo, c.secret, c.openedStateId, c.mergedStateId,
			p.archivedAt
		FROM project_github_repo c JOIN project p ON p.id = c.projectId
		WHERE c.id = ${connectionId} AND c.provider = ${forge.provider}
	`
	)[0] as (Connection & Pick<tables["project"], "archivedAt">) | undefined;
	if (!connection) return reply(404, "Not found");

	if (!forge.signatureMatches(connection.secret, body, request.headers)) {
		return reply(401, "Signature doesn't match");
	}
	if (!deliveriesByConnection.consume(connectionId).allowed) {
		return reply(429, "Too many deliveries");
	}

	const event = forge.event(request.headers);
	if (event === "ping") return reply(200, "pong");

	let payload: unknown;
	try {
		payload = parsePayload(request, body);
	} catch {
		return reply(400, "Payload isn't JSON");
	}

	const delivery = forge.parse(event, payload);
	if (!delivery) return reply(200, "Ignored: not an event smelp follows");
	// GitHub, Gitea and GitLab names are case-insensitive.
	if (delivery.repo.toLowerCase() !== connection.repo.toLowerCase()) {
		return reply(200, "Ignored: this webhook is for another repository");
	}

	// An archived project is read-only, and the forge would retry a refusal.
	if (connection.archivedAt !== null) {
		return reply(200, "Ignored: the project is archived");
	}

	const moves = await linkRefs(connection.projectId, forge.provider, delivery);
	await moveByRules(connection, moves, forge.provider, delivery.sender);
	return reply(200, "OK");
}

/** POST /api/github/webhook/:connectionId, which a project's GitHub webhook calls. */
export const githubWebhookResponse = (request: Request, connectionId: string) =>
	webhookResponse(request, connectionId, GITHUB);

/** POST /api/gitea/webhook/:connectionId, for a Gitea or Forgejo webhook. */
export const giteaWebhookResponse = (request: Request, connectionId: string) =>
	webhookResponse(request, connectionId, GITEA);

/** POST /api/gitlab/webhook/:connectionId, for a GitLab webhook. */
export const gitlabWebhookResponse = (request: Request, connectionId: string) =>
	webhookResponse(request, connectionId, GITLAB);
