import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import {
	readableProjectIds,
	requireProjectPermission,
	requireWorkspacePermission,
} from "../lib/access";
import { issueTypesOf } from "../lib/issue-type";
import { base } from "../orpc";

const sql = new DB().sqlite;

/** A project's work item types, in their list order. */
export const findIssueTypes = base
	.input(v.object({ projectId: v.string() }))
	.handler(async ({ input, context }) => {
		const { project } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"space:read",
			{ public: true },
		);
		return issueTypesOf(project.id);
	});

/**
 * The types of every project in the workspace the viewer can read, so a list
 * of items from several projects can draw each one's type.
 */
export const findWorkspaceIssueTypes = base
	.input(v.object({ workspaceId: v.string() }))
	.handler(async ({ input, context }) => {
		const { viewer, workspace } = await requireWorkspacePermission(
			context.headers,
			input.workspaceId,
			"space:read",
			{ public: true },
		);
		const projects = (await sql`
			SELECT id FROM project WHERE workspaceId = ${workspace.id}
		`) as Pick<tables["project"], "id">[];
		const readable = await readableProjectIds(
			viewer,
			projects.map((project) => project.id),
		);
		if (readable.size === 0) return [];
		return (await sql`
			SELECT * FROM issue_type
			WHERE projectId IN ${sql([...readable])}
			ORDER BY projectId, position, rowid
		`) as tables["issue_type"][];
	});
