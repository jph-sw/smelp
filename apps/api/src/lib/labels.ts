import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import type { SQL } from "bun";
import * as v from "valibot";

const sql = new DB().sqlite;

type Link = { issueId: string; labelId: string };

// An item's labels are listed by name, the order they show in.
export async function labelIdsByIssue(issueIds: string[]) {
	if (issueIds.length === 0) return new Map<string, string[]>();
	const links = (await sql`
		SELECT issue_label.issueId, issue_label.labelId
		FROM issue_label
		JOIN label ON label.id = issue_label.labelId
		WHERE issue_label.issueId IN ${sql(issueIds)}
		ORDER BY label.name COLLATE NOCASE, label.id
	`) as Link[];
	const byIssue = new Map<string, string[]>();
	for (const { issueId, labelId } of links) {
		const ids = byIssue.get(issueId) ?? [];
		ids.push(labelId);
		byIssue.set(issueId, ids);
	}
	return byIssue;
}

export async function labelIdsOfIssue(issueId: string) {
	const links = (await sql`
		SELECT issue_label.labelId
		FROM issue_label
		JOIN label ON label.id = issue_label.labelId
		WHERE issue_label.issueId = ${issueId}
		ORDER BY label.name COLLATE NOCASE, label.id
	`) as Pick<Link, "labelId">[];
	return links.map((link) => link.labelId);
}

// A new item's labels, given by id.
export const LabelIdsInput = v.pipe(
	v.array(v.pipe(v.string(), v.minLength(1))),
	v.maxLength(50),
);

// The names of labels a new item starts with, which must all be the project's.
export async function labelNamesInProject(
	db: SQL,
	labelIds: string[],
	projectId: string,
) {
	if (labelIds.length === 0) return [];
	const labels = (await db`
		SELECT name FROM label WHERE id IN ${db(labelIds)} AND projectId = ${projectId}
		ORDER BY name COLLATE NOCASE, id
	`) as Pick<tables["label"], "name">[];
	if (labels.length !== labelIds.length) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Labels must belong to the work item's project",
		});
	}
	return labels.map((label) => label.name);
}

export function emitLabelsAdded(
	issue: tables["issue"],
	actorId: string,
	names: string[],
) {
	for (const name of names) {
		eventBus.emit({
			type: "issue.label_added",
			entityId: issue.id,
			actorId,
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
}
