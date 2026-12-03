import { DB, type tables } from "@smelp/db";
import { type DomainEvent, eventBus } from "@smelp/events";
import {
	type Delivery,
	type GithubRef,
	issueKeys,
	parseDelivery,
	pullRequestMilestones,
	signatureMatches,
} from "./github";
import { RateLimiter } from "./rate-limit";
import { readBody } from "./read-body";

const sql = new DB().sqlite;

export const MAX_DELIVERY_BYTES = 1024 * 1024;

// Bun's SQLite driver fails a statement with 65,536 or more bound values, and a
// 1 MB delivery can name over twice as many keys.
const KEYS_PER_QUERY = 1000;

// GitHub sends a burst for a busy push, but nothing near this. Only signed
// deliveries count, so a stranger can't use up a connection's allowance.
const deliveriesByConnection = new RateLimiter(300, 60 * 1000);

const reply = (status: number, text: string) =>
	new Response(text, { status, headers: { "content-type": "text/plain" } });

// GitHub sends JSON, or a form with the JSON in "payload" when the webhook's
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
	delivery: Delivery,
	ref: GithubRef,
	keys: string[],
): Promise<DomainEvent[]> {
	if (ref.kind !== "pull_request") return [];
	const stale = (await tx`
		SELECT r.id, i.id AS issueId, i.workspaceId, i.projectId, i.title
		FROM issue_github_ref r JOIN issue i ON i.id = r.issueId
		WHERE i.projectId = ${projectId} AND r.repo = ${delivery.repo}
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
				githubLogin: delivery.sender,
			},
		});
	}
	return events;
}

// Each ref is stored once per item it names, so a redelivery or an edited pull
// request updates the row instead of adding one.
async function linkRefs(projectId: string, delivery: Delivery) {
	const keysByRef = delivery.refs.map((ref) => issueKeys(ref.text, projectId));
	const keys = [...new Set(keysByRef.flat())];
	const hasPullRequest = delivery.refs.some(
		(ref) => ref.kind === "pull_request",
	);
	if (keys.length === 0 && !hasPullRequest) return;

	const issueById = new Map<string, LinkedIssue>();
	for (let start = 0; start < keys.length; start += KEYS_PER_QUERY) {
		const chunk = keys.slice(start, start + KEYS_PER_QUERY);
		const issues = (await sql`
			SELECT id, workspaceId, projectId, title FROM issue
			WHERE projectId = ${projectId} AND id IN ${sql(chunk)}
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
						id, issueId, repo, kind, ref, title, url, state, author,
						createdAt, updatedAt
					) VALUES (
						${crypto.randomUUID()}, ${issue.id}, ${delivery.repo}, ${ref.kind},
						${ref.ref}, ${ref.title}, ${ref.url}, ${ref.state}, ${ref.author},
						${now}, ${now}
					)
					ON CONFLICT (issueId, repo, kind, ref) DO UPDATE SET
						title = excluded.title,
						url = excluded.url,
						state = excluded.state,
						author = COALESCE(excluded.author, issue_github_ref.author),
						updatedAt = excluded.updatedAt
				`;

				for (const milestone of pullRequestMilestones(ref, existing?.state)) {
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
							githubLogin: delivery.sender,
						},
					});
				}
			}
		}
	});
	for (const event of events) eventBus.emit(event);
}

/** POST /api/github/webhook/:connectionId, which a project's GitHub webhook calls. */
export async function githubWebhookResponse(
	request: Request,
	connectionId: string,
) {
	if (request.method !== "POST") {
		return new Response("Method not allowed", {
			status: 405,
			headers: { Allow: "POST" },
		});
	}
	const body = await readBody(request, MAX_DELIVERY_BYTES);
	if (!body) return reply(413, "Payload too large");

	const connection = (
		await sql`
		SELECT c.projectId, c.repo, c.secret, p.archivedAt
		FROM project_github_repo c JOIN project p ON p.id = c.projectId
		WHERE c.id = ${connectionId}
	`
	)[0] as
		| (Pick<tables["project_github_repo"], "projectId" | "repo" | "secret"> &
				Pick<tables["project"], "archivedAt">)
		| undefined;
	if (!connection) return reply(404, "Not found");

	const signature = request.headers.get("x-hub-signature-256");
	if (!signatureMatches(connection.secret, body, signature)) {
		return reply(401, "Signature doesn't match");
	}
	if (!deliveriesByConnection.consume(connectionId).allowed) {
		return reply(429, "Too many deliveries");
	}

	const event = request.headers.get("x-github-event") ?? "";
	if (event === "ping") return reply(200, "pong");

	let payload: unknown;
	try {
		payload = parsePayload(request, body);
	} catch {
		return reply(400, "Payload isn't JSON");
	}

	const delivery = parseDelivery(event, payload);
	if (!delivery) return reply(200, "Ignored: not an event smelp follows");
	// GitHub names are case-insensitive.
	if (delivery.repo.toLowerCase() !== connection.repo.toLowerCase()) {
		return reply(
			200,
			"Ignored: the project is connected to another repository",
		);
	}

	// An archived project is read-only, and GitHub would retry a refusal.
	if (connection.archivedAt !== null) {
		return reply(200, "Ignored: the project is archived");
	}

	await linkRefs(connection.projectId, delivery);
	return reply(200, "OK");
}
