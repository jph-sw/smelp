import { ORPCError } from "@orpc/server";
import { DB, DEFAULTS, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import { SQL } from "bun";
import * as v from "valibot";
import { requireProjectPermission, requireUser } from "../lib/access";
import { appUrlFromHeaders } from "../lib/app-url";
import {
	detachRelease,
	emitReleaseChanges,
	type ReleaseChange,
	releaseIdsOfIssue,
	writeIssueReleases,
} from "../lib/issue-releases";
import { releaseNotes } from "../lib/release-notes";
import { base } from "../orpc";

const sql = new DB().sqlite;

export type Release = tables["release"];

/** A release's fix items counted by state group, like a module's progress. */
export type ReleaseProgress = {
	total: number;
	done: number;
	inProgress: number;
	notStarted: number;
	cancelled: number;
	points: { total: number; done: number };
};

export type ReleaseWithProgress = Release & { progress: ReleaseProgress };

const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80));
const Description = v.pipe(v.string(), v.maxLength(2_000));
const Status = v.picklist(DEFAULTS.RELEASE_STATUSES);
// An empty id would be stored as-is and skip the checks that guard real ones.
const NonEmpty = v.pipe(v.string(), v.minLength(1));
const Day = v.pipe(
	v.string(),
	v.regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31"),
	v.check((value) => {
		const date = new Date(`${value}T00:00:00Z`);
		return (
			!Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
		);
	}, "That isn't a real date"),
);

// Asking about a project the viewer can't read looks the same as asking about one
// that doesn't exist, so private projects don't give themselves away.
async function requireReadableProject(headers: Headers, projectId: string) {
	await requireProjectPermission(headers, projectId, "space:read", {
		public: true,
	});
}

// Same rule as the project's modules and custom fields: it takes someone who can
// update the project.
async function requireManageableProject(headers: Headers, projectId: string) {
	await requireUser(headers);
	await requireReadableProject(headers, projectId);
	return requireProjectPermission(headers, projectId, "space:update");
}

async function requireManageableRelease(headers: Headers, releaseId: string) {
	const found = (await sql`SELECT * FROM release WHERE id = ${releaseId}`)[0] as
		| Release
		| undefined;
	if (!found) {
		await requireUser(headers);
		throw new ORPCError("NOT_FOUND");
	}
	await requireManageableProject(headers, found.projectId);
	return found;
}

async function loadRelease(id: string) {
	const found = (await sql`SELECT * FROM release WHERE id = ${id}`)[0] as
		| Release
		| undefined;
	if (!found) throw new ORPCError("NOT_FOUND");
	return found;
}

const isDuplicateName = (error: unknown) =>
	error instanceof SQL.SQLiteError && error.code === "SQLITE_CONSTRAINT_UNIQUE";

const duplicateName = () =>
	new ORPCError("CONFLICT", {
		message: "A release with this name already exists in the project",
	});

// Days as YYYY-MM-DD compare correctly as strings.
function checkDates(startDate: string | null, releaseDate: string | null) {
	if (startDate && releaseDate && startDate > releaseDate) {
		throw new ORPCError("BAD_REQUEST", {
			message: "The start date must be on or before the release date",
		});
	}
}

async function requireReadableRelease(headers: Headers, releaseId: string) {
	const found = (await sql`SELECT * FROM release WHERE id = ${releaseId}`)[0] as
		| Release
		| undefined;
	if (!found) throw new ORPCError("NOT_FOUND");
	await requireReadableProject(headers, found.projectId);
	return found;
}

// Counts the items whose fix release this is, leaving out the trash. Cancelled
// items are neither work left nor work done, and points leave them out of the
// total, as modules and cycles do.
async function progressOf(releaseId: string): Promise<ReleaseProgress> {
	const [row] = (await sql`
		SELECT
			COUNT(issue.id) AS total,
			COUNT(CASE WHEN state."group" = 'completed' THEN 1 END) AS done,
			COUNT(CASE WHEN state."group" = 'started' THEN 1 END) AS inProgress,
			COUNT(CASE WHEN state."group" = 'cancelled' THEN 1 END) AS cancelled,
			TOTAL(CASE WHEN state."group" <> 'cancelled' THEN issue.estimate END) AS pointsTotal,
			TOTAL(CASE WHEN state."group" = 'completed' THEN issue.estimate END) AS pointsDone
		FROM issue_release
		JOIN issue ON issue.id = issue_release.issueId AND issue.deletedAt IS NULL
		LEFT JOIN state ON state.id = issue.state
		WHERE issue_release.releaseId = ${releaseId} AND issue_release.kind = 'fix'
	`) as {
		total: number;
		done: number;
		inProgress: number;
		cancelled: number;
		pointsTotal: number;
		pointsDone: number;
	}[];
	const { total, done, inProgress, cancelled, pointsTotal, pointsDone } =
		row ?? {
			total: 0,
			done: 0,
			inProgress: 0,
			cancelled: 0,
			pointsTotal: 0,
			pointsDone: 0,
		};
	return {
		total,
		done,
		inProgress,
		cancelled,
		notStarted: total - done - inProgress - cancelled,
		points: { total: pointsTotal, done: pointsDone },
	};
}

// Only a change into "released" counts, so editing a released release's date
// doesn't announce it again.
async function emitReleased(headers: Headers, old: Release, release: Release) {
	if (old.status === "released" || release.status !== "released") return;
	const caller = await requireUser(headers);
	const project = (
		await sql`SELECT name, workspaceId FROM project WHERE id = ${release.projectId}`
	)[0] as Pick<tables["project"], "name" | "workspaceId">;
	eventBus.emit({
		type: "release.released",
		workspaceId: project.workspaceId,
		actorId: caller.userId,
		entityId: release.id,
		payload: {
			projectId: release.projectId,
			projectName: project.name,
			name: release.name,
			releaseDate: release.releaseDate,
		},
	});
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

export const findReleases = base
	.input(v.object({ projectId: v.string() }))
	.handler(async ({ input, context }) => {
		await requireReadableProject(context.headers, input.projectId);
		return (await sql`
			SELECT * FROM release
			WHERE projectId = ${input.projectId}
			ORDER BY position, id
		`) as Release[];
	});

export const findRelease = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }): Promise<ReleaseWithProgress> => {
		const found = await requireReadableRelease(context.headers, input.id);
		return { ...found, progress: await progressOf(found.id) };
	});

// The notes name the completed items whose fix release this is, grouped by type.
export const findReleaseNotes = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const found = await requireReadableRelease(context.headers, input.id);
		return releaseNotes(found, appUrlFromHeaders(context.headers));
	});

// A new release goes to the end of the project's list.
export const createRelease = base
	.input(
		v.object({
			projectId: NonEmpty,
			name: Name,
			description: v.optional(Description, ""),
			startDate: v.optional(v.nullable(Day)),
			releaseDate: v.optional(v.nullable(Day)),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller, project } = await requireManageableProject(
			context.headers,
			input.projectId,
		);
		const startDate = input.startDate ?? null;
		const releaseDate = input.releaseDate ?? null;
		checkDates(startDate, releaseDate);

		const id = crypto.randomUUID();
		const now = Date.now();
		try {
			await sql`
				INSERT INTO release (
					id, projectId, name, description, startDate, releaseDate, status,
					position, createdAt, createdBy, updatedAt
				)
				SELECT ${id}, ${project.id}, ${input.name}, ${input.description},
					${startDate}, ${releaseDate}, 'unreleased',
					COALESCE(MAX(position) + 1, 0), ${now}, ${caller.userId}, ${now}
				FROM release WHERE projectId = ${project.id}
			`;
		} catch (error) {
			if (isDuplicateName(error)) throw duplicateName();
			throw error;
		}
		return loadRelease(id);
	});

// Changes a release's details or its status. Setting the status to "released"
// here doesn't fill the release date; markReleased does.
export const updateRelease = base
	.input(
		v.object({
			id: NonEmpty,
			name: v.optional(Name),
			description: v.optional(Description),
			startDate: v.optional(v.nullable(Day)),
			releaseDate: v.optional(v.nullable(Day)),
			status: v.optional(Status),
		}),
	)
	.handler(async ({ input, context }) => {
		const old = await requireManageableRelease(context.headers, input.id);
		const next = {
			name: input.name ?? old.name,
			description: input.description ?? old.description,
			startDate:
				input.startDate === undefined ? old.startDate : input.startDate,
			releaseDate:
				input.releaseDate === undefined ? old.releaseDate : input.releaseDate,
			status: input.status ?? old.status,
		};
		checkDates(next.startDate, next.releaseDate);

		let written: unknown[];
		try {
			written = await sql`
				UPDATE release SET
					name = ${next.name},
					description = ${next.description},
					startDate = ${next.startDate},
					releaseDate = ${next.releaseDate},
					status = ${next.status},
					updatedAt = ${Date.now()}
				WHERE id = ${old.id}
				RETURNING id
			`;
		} catch (error) {
			if (isDuplicateName(error)) throw duplicateName();
			throw error;
		}
		if (written.length === 0) throw new ORPCError("NOT_FOUND");
		const release = await loadRelease(old.id);
		await emitReleased(context.headers, old, release);
		return release;
	});

// Marks a release released. The release date becomes the day given, or stays
// what it was, or becomes today (UTC) when it was open. With moveOpenTo, the
// items not yet completed or cancelled get that other unreleased release of the
// project as their fix release instead of this one.
export const markReleased = base
	.input(
		v.object({
			id: NonEmpty,
			releaseDate: v.optional(Day),
			moveOpenTo: v.optional(NonEmpty),
		}),
	)
	.handler(async ({ input, context }) => {
		const old = await requireManageableRelease(context.headers, input.id);
		const caller = await requireUser(context.headers);
		const releaseDate = input.releaseDate ?? old.releaseDate ?? todayUtc();
		checkDates(old.startDate, releaseDate);
		const moved = await sql.begin("IMMEDIATE", async (tx) => {
			const changed: { issue: OpenItem; changes: ReleaseChange[] }[] = [];
			if (input.moveOpenTo !== undefined) {
				const target = (
					(await tx`
						SELECT id, status FROM release
						WHERE id = ${input.moveOpenTo} AND projectId = ${old.projectId}
					`) as Pick<Release, "id" | "status">[]
				)[0];
				if (!target || target.id === old.id || target.status !== "unreleased") {
					throw new ORPCError("BAD_REQUEST", {
						message:
							"Open work items can only move to another unreleased release of the project",
					});
				}
				const open = (await tx`
					SELECT issue.id, issue.title, issue.workspaceId, issue.projectId
					FROM issue_release
					JOIN issue ON issue.id = issue_release.issueId
					JOIN state ON state.id = issue.state
					WHERE issue_release.releaseId = ${old.id}
						AND issue_release.kind = 'fix'
						AND issue.deletedAt IS NULL
						AND state."group" NOT IN ('completed', 'cancelled')
					ORDER BY issue.id
				`) as OpenItem[];
				for (const issue of open) {
					const { fixReleaseIds } = await releaseIdsOfIssue(issue.id, tx);
					const next = [
						...new Set([
							...fixReleaseIds.filter((id) => id !== old.id),
							target.id,
						]),
					];
					const changes = await writeIssueReleases(tx, issue, {
						fixReleaseIds: next,
					});
					await tx`
						UPDATE issue SET updatedAt = ${Date.now()}, updatedBy = ${caller.userId}
						WHERE id = ${issue.id}
					`;
					changed.push({ issue, changes });
				}
			}
			const written = await tx`
				UPDATE release SET
					status = 'released',
					releaseDate = ${releaseDate},
					updatedAt = ${Date.now()}
				WHERE id = ${old.id}
				RETURNING id
			`;
			if (written.length === 0) throw new ORPCError("NOT_FOUND");
			return changed;
		});
		for (const { issue, changes } of moved) {
			emitReleaseChanges(issue, caller.userId, changes);
		}
		const release = await loadRelease(old.id);
		await emitReleased(context.headers, old, release);
		return release;
	});

type OpenItem = Pick<
	tables["issue"],
	"id" | "title" | "workspaceId" | "projectId"
>;

export const reorderReleases = base
	.input(v.object({ projectId: NonEmpty, releaseIds: v.array(NonEmpty) }))
	.handler(async ({ input, context }) => {
		await requireManageableProject(context.headers, input.projectId);

		// The list is checked under the write lock, so a release another process adds
		// or deletes meanwhile can't be left out of the new order.
		await sql.begin("IMMEDIATE", async (tx) => {
			const existing = (await tx`
				SELECT id FROM release WHERE projectId = ${input.projectId}
			`) as { id: string }[];
			const sent = new Set(input.releaseIds);
			const sameReleases =
				existing.length === input.releaseIds.length &&
				sent.size === existing.length &&
				existing.every((release) => sent.has(release.id));
			if (!sameReleases) {
				throw new ORPCError("BAD_REQUEST", {
					message: "The order must list every release in the project once",
				});
			}
			for (const [position, id] of input.releaseIds.entries()) {
				await tx`UPDATE release SET position = ${position} WHERE id = ${id}`;
			}
		});
		return { success: true };
	});

export const deleteRelease = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const found = await requireManageableRelease(context.headers, input.id);
		const caller = await requireUser(context.headers);
		// The work items stay, without the release, and each gets a timeline entry.
		const result = await sql.begin("IMMEDIATE", async (tx) => {
			const detached = await detachRelease(tx, found, caller.userId);
			const deleted =
				await tx`DELETE FROM release WHERE id = ${found.id} RETURNING id`;
			return { detached, deleted: deleted.length > 0 };
		});
		if (!result.deleted) throw new ORPCError("NOT_FOUND");
		for (const { issue, change } of result.detached) {
			emitReleaseChanges(issue, caller.userId, [change], "deleted");
		}
		return { id: found.id };
	});
