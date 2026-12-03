import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import {
	type Access,
	membership,
	requireIssueRead,
	requireUser,
	type Viewer,
} from "../lib/access";
import { unwatch, watch } from "../lib/watchers";
import { base } from "../orpc";

const sql = new DB().sqlite;

// Notifications only reach people in the item's workspace, so only they can watch.
async function inWorkspace(userId: string, workspaceId: string) {
	const row = (
		await sql`
			SELECT 1 AS found FROM auth_space_member
			JOIN workspace ON workspace.spaceId = auth_space_member.spaceId
			WHERE workspace.id = ${workspaceId} AND auth_space_member.userId = ${userId}
		`
	)[0];
	return row !== undefined;
}

// Watching is open to read-only guests, like comments, but not to someone who reads
// a public project from outside it, and not on an archived project. findWatchers
// reports this same answer as canWatch, so the toggle shows only when it works.
async function mayWatch(
	viewer: Viewer,
	access: Access,
	issue: tables["issue"],
	project: tables["project"],
) {
	return (
		viewer.kind === "user" &&
		(access.kind === "member" || access.kind === "instanceAdmin") &&
		project.archivedAt === null &&
		(await inWorkspace(viewer.userId, issue.workspaceId))
	);
}

async function describeWatchers(
	viewer: Viewer,
	access: Access,
	issue: tables["issue"],
	project: tables["project"],
) {
	const watchers = (await sql`
		SELECT auth_user.id, auth_user.displayName AS name, auth_user.image
		FROM issue_watcher
		JOIN auth_user ON auth_user.id = issue_watcher.userId
		WHERE issue_watcher.issueId = ${issue.id}
		ORDER BY issue_watcher.createdAt ASC, auth_user.displayName ASC
	`) as { id: string; name: string; image: string | null }[];

	const userId = viewer.kind === "user" ? viewer.userId : null;
	return {
		watching: watchers.some((watcher) => watcher.id === userId),
		canWatch: await mayWatch(viewer, access, issue, project),
		count: watchers.length,
		watchers,
	};
}

export const findWatchers = base
	.input(v.object({ issueId: v.string() }))
	.handler(async ({ input, context }) => {
		const { issue, viewer, access, project } = await requireIssueRead(
			context.headers,
			input.issueId,
		);
		return describeWatchers(viewer, access, issue, project);
	});

// The desired state rather than a toggle, so a repeated call changes nothing.
export const setWatching = base
	.input(v.object({ issueId: v.string(), watching: v.boolean() }))
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		const { issue, viewer, access, project } = await requireIssueRead(
			context.headers,
			input.issueId,
		);
		if (!(await mayWatch(viewer, access, issue, project))) {
			throw new ORPCError("FORBIDDEN");
		}

		if (input.watching) await watch(issue.id, [caller.userId]);
		else await unwatch(issue.id, caller.userId);

		return describeWatchers(viewer, access, issue, project);
	});

// Only adds. Who else watches is theirs to undo, through setWatching.
export const addWatcher = base
	.input(v.object({ issueId: v.string(), userId: v.string() }))
	.handler(async ({ input, context }) => {
		const { issue, viewer, access, project } = await requireIssueRead(
			context.headers,
			input.issueId,
		);
		if (!(await mayWatch(viewer, access, issue, project))) {
			throw new ORPCError("FORBIDDEN");
		}

		const target: Viewer = { kind: "user", userId: input.userId };
		const targetAccess: Access = (await membership(
			target,
			project.spaceId,
		)) ?? { kind: "none" };
		if (!(await mayWatch(target, targetAccess, issue, project))) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Only members of the item's project can watch it",
			});
		}

		await watch(issue.id, [input.userId]);
		return describeWatchers(viewer, access, issue, project);
	});
