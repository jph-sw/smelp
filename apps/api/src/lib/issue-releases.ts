import { ORPCError } from "@orpc/server";
import { DB, type IssueReleaseKind, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import type { TransactionSQL } from "bun";
import * as v from "valibot";

const sql = new DB().sqlite;
type Sql = typeof sql | TransactionSQL;

export const MAX_RELEASES_PER_KIND = 50;

/** What an issue procedure takes for one list: release ids, replacing the list. */
export const ReleaseIdsInput = v.pipe(
	v.array(v.pipe(v.string(), v.minLength(1))),
	v.maxLength(MAX_RELEASES_PER_KIND),
);

/** An item's releases, each list in the project's release order. */
export type IssueReleases = {
	fixReleaseIds: string[];
	affectsReleaseIds: string[];
};

/** The lists an issue procedure was given. A list left out keeps its releases. */
export type IssueReleasesInput = Partial<IssueReleases>;

const LISTS: Record<IssueReleaseKind, keyof IssueReleases> = {
	fix: "fixReleaseIds",
	affects: "affectsReleaseIds",
};

const FIELDS = { fix: "fixRelease", affects: "affectsRelease" } as const;

type Link = Pick<tables["issue_release"], "issueId" | "releaseId" | "kind">;

/** Each item's releases. Items with none get empty lists. */
export async function releaseIdsByIssue(
	issueIds: string[],
	db: Sql = sql,
): Promise<Map<string, IssueReleases>> {
	const result = new Map<string, IssueReleases>(
		issueIds.map((id) => [id, { fixReleaseIds: [], affectsReleaseIds: [] }]),
	);
	if (issueIds.length === 0) return result;
	const links = (await db`
		SELECT issue_release.issueId, issue_release.releaseId, issue_release.kind
		FROM issue_release
		JOIN release ON release.id = issue_release.releaseId
		WHERE issue_release.issueId IN ${db(issueIds)}
		ORDER BY release.position, release.id
	`) as Link[];
	for (const link of links) {
		result.get(link.issueId)?.[LISTS[link.kind]].push(link.releaseId);
	}
	return result;
}

export async function releaseIdsOfIssue(
	issueId: string,
	db: Sql = sql,
): Promise<IssueReleases> {
	return (
		(await releaseIdsByIssue([issueId], db)).get(issueId) ?? {
			fixReleaseIds: [],
			affectsReleaseIds: [],
		}
	);
}

type ReleaseRef = Pick<tables["release"], "id" | "name">;

/** A release added to or taken off one of an item's lists. */
export type ReleaseChange = {
	kind: IssueReleaseKind;
	release: ReleaseRef;
	added: boolean;
};

/**
 * Replaces the lists `input` gives, in the caller's transaction. Every id must
 * be a release of the item's project; archived ones are accepted, so an
 * integration can still set them. Returns what was added and removed.
 */
export async function writeIssueReleases(
	tx: TransactionSQL,
	issue: Pick<tables["issue"], "id" | "projectId">,
	input: IssueReleasesInput,
): Promise<ReleaseChange[]> {
	const kinds = (Object.keys(LISTS) as IssueReleaseKind[]).filter(
		(kind) => input[LISTS[kind]] !== undefined,
	);
	if (kinds.length === 0) return [];
	const releases = new Map(
		(
			(await tx`
				SELECT id, name FROM release WHERE projectId = ${issue.projectId}
			`) as ReleaseRef[]
		).map((release) => [release.id, release]),
	);
	// In the project's release order, so removals are logged in that order.
	const current = (await tx`
		SELECT issue_release.releaseId, issue_release.kind
		FROM issue_release
		JOIN release ON release.id = issue_release.releaseId
		WHERE issue_release.issueId = ${issue.id}
		ORDER BY release.position, release.id
	`) as Pick<Link, "releaseId" | "kind">[];

	const changes: ReleaseChange[] = [];
	for (const kind of kinds) {
		const wanted = new Set(input[LISTS[kind]]);
		for (const id of wanted) {
			if (!releases.has(id)) {
				throw new ORPCError("BAD_REQUEST", {
					message: "This release doesn't belong to the work item's project",
				});
			}
		}
		const had = new Set(
			current.filter((link) => link.kind === kind).map((l) => l.releaseId),
		);
		const removed = [...had].filter((id) => !wanted.has(id));
		const added = [...wanted].filter((id) => !had.has(id));
		if (removed.length > 0) {
			await tx`
				DELETE FROM issue_release
				WHERE issueId = ${issue.id} AND kind = ${kind}
					AND releaseId IN ${tx(removed)}
			`;
		}
		if (added.length > 0) {
			const rows: tables["issue_release"][] = added.map((releaseId) => ({
				issueId: issue.id,
				releaseId,
				kind,
			}));
			await tx`INSERT INTO issue_release ${tx(rows)}`;
		}
		for (const id of removed) {
			// A release of another project can't be linked, so it is always here.
			const release = releases.get(id) ?? { id, name: "a deleted release" };
			changes.push({ kind, release, added: false });
		}
		for (const id of added) {
			changes.push({
				kind,
				release: releases.get(id) as ReleaseRef,
				added: true,
			});
		}
	}
	return changes;
}

async function linksWithNames(db: Sql, issueId: string) {
	return (await db`
		SELECT issue_release.kind, release.id, release.name
		FROM issue_release
		JOIN release ON release.id = issue_release.releaseId
		WHERE issue_release.issueId = ${issueId}
		ORDER BY release.position, release.id, issue_release.kind
	`) as (ReleaseRef & { kind: IssueReleaseKind })[];
}

/** Copies every release of one item to another in the same project (duplicating). */
export async function copyIssueReleases(
	tx: TransactionSQL,
	fromIssueId: string,
	toIssueId: string,
): Promise<ReleaseChange[]> {
	const links = await linksWithNames(tx, fromIssueId);
	if (links.length > 0) {
		await tx`
			INSERT INTO issue_release (issueId, releaseId, kind)
			SELECT ${toIssueId}, releaseId, kind
			FROM issue_release WHERE issueId = ${fromIssueId}
		`;
	}
	return links.map(({ kind, id, name }) => ({
		kind,
		release: { id, name },
		added: true,
	}));
}

/**
 * Carries an item's releases over to its new row in another project. A release
 * stays when the target has one with the same name, ignoring case. Returns the
 * releases dropped (with the old project's release), as removals.
 */
export async function remapIssueReleases(
	tx: TransactionSQL,
	fromIssueId: string,
	toIssueId: string,
	targetProjectId: string,
): Promise<ReleaseChange[]> {
	const links = await linksWithNames(tx, fromIssueId);
	if (links.length === 0) return [];
	const theirs = new Map(
		(
			(await tx`
				SELECT id, name FROM release WHERE projectId = ${targetProjectId}
			`) as ReleaseRef[]
		).map((release) => [release.name.toLowerCase(), release.id]),
	);
	const dropped: ReleaseChange[] = [];
	for (const { kind, id, name } of links) {
		const match = theirs.get(name.toLowerCase());
		if (match) {
			await tx`
				INSERT INTO issue_release (issueId, releaseId, kind)
				VALUES (${toIssueId}, ${match}, ${kind})
			`;
		} else {
			dropped.push({ kind, release: { id, name }, added: false });
		}
	}
	return dropped;
}

type DetachedIssue = Pick<
	tables["issue"],
	"id" | "title" | "workspaceId" | "projectId"
>;

/**
 * Takes a release off every item that has it, before the release is deleted, in
 * the caller's transaction, marking those items changed by `actorId`. Returns
 * each link it removed, with its item, for emitReleaseChanges with reason
 * "deleted". Items in the trash lose the link too, but get no timeline entry.
 */
export async function detachRelease(
	tx: TransactionSQL,
	release: ReleaseRef,
	actorId: string,
): Promise<{ issue: DetachedIssue; change: ReleaseChange }[]> {
	const rows = (await tx`
		SELECT issue.id, issue.title, issue.workspaceId, issue.projectId,
			issue_release.kind
		FROM issue_release
		JOIN issue ON issue.id = issue_release.issueId
		WHERE issue_release.releaseId = ${release.id} AND issue.deletedAt IS NULL
		ORDER BY issue.id, issue_release.kind
	`) as (DetachedIssue & { kind: IssueReleaseKind })[];
	if (rows.length > 0) {
		await tx`
			UPDATE issue SET updatedAt = ${Date.now()}, updatedBy = ${actorId}
			WHERE id IN ${tx([...new Set(rows.map((row) => row.id))])}
		`;
	}
	await tx`DELETE FROM issue_release WHERE releaseId = ${release.id}`;
	return rows.map(({ kind, ...issue }) => ({
		issue,
		change: { kind, release, added: false },
	}));
}

/**
 * Logs each change as an `issue.release_added` or `issue.release_removed`
 * event. `reason` is set when the change wasn't an edit of the item: "moved" for
 * a release a move to another project dropped, "deleted" for a deleted release.
 */
export function emitReleaseChanges(
	issue: Pick<tables["issue"], "id" | "workspaceId" | "projectId" | "title">,
	actorId: string,
	changes: ReleaseChange[],
	reason?: "moved" | "deleted",
): void {
	for (const { kind, release, added } of changes) {
		eventBus.emit({
			type: added ? "issue.release_added" : "issue.release_removed",
			entityId: issue.id,
			workspaceId: issue.workspaceId,
			actorId,
			payload: {
				projectId: issue.projectId,
				title: issue.title,
				field: FIELDS[kind],
				oldValue: added ? null : release.name,
				newValue: added ? release.name : null,
				releaseId: release.id,
				...(reason ? { reason } : {}),
			},
		});
	}
}
