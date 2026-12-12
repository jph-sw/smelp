import { ORPCError } from "@orpc/server";
import { Auth } from "@smelp/auth";
import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import {
	requireIssueRead,
	requireProjectPermission,
	requireUser,
} from "../lib/access";
import { base } from "../orpc";

const sql = new DB().sqlite;
const auth = new Auth();

// A thousand hours in one entry is far past any real day of work, and keeps a
// typo like "150000m" from skewing every total.
const Minutes = v.pipe(
	v.number(),
	v.integer(),
	v.minValue(1),
	v.maxValue(60_000),
);

// A real calendar day, as YYYY-MM-DD.
const Day = v.pipe(
	v.string(),
	v.regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a day as YYYY-MM-DD"),
	v.check((value) => {
		const date = new Date(`${value}T00:00:00Z`);
		return (
			!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
		);
	}, "Enter a real day"),
);

// An empty note means none.
const Note = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(2_000),
	v.transform((value) => (value === "" ? null : value)),
);

export type WorkLogEntry = tables["work_log"] & {
	userName: string | null;
	userImage: string | null;
};

async function findIssueOrThrow(issueId: string) {
	const issue = (
		await sql`SELECT * FROM issue WHERE id = ${issueId} AND deletedAt IS NULL`
	)[0] as tables["issue"] | undefined;
	if (!issue) throw new ORPCError("NOT_FOUND");
	return issue;
}

async function findEntry(id: string) {
	return (
		await sql`
			SELECT
				work_log.*,
				auth_user.displayName AS userName,
				auth_user.image AS userImage
			FROM work_log
			LEFT JOIN auth_user ON auth_user.id = work_log.userId
			WHERE work_log.id = ${id}
		`
	)[0] as WorkLogEntry | undefined;
}

function requireTimeTracking(project: tables["project"]) {
	if (project.timeTracking !== 1) {
		throw new ORPCError("BAD_REQUEST", {
			message: "This project doesn't track time.",
		});
	}
}

/**
 * The entry and its item, for a change to it: members change their own
 * entries, project admins anyone's.
 */
async function requireEntryWrite(headers: Headers, id: string) {
	const caller = await requireUser(headers);
	const entry = (await sql`SELECT * FROM work_log WHERE id = ${id}`)[0] as
		| tables["work_log"]
		| undefined;
	if (!entry) throw new ORPCError("NOT_FOUND");
	const issue = await findIssueOrThrow(entry.issueId);
	const { project } = await requireProjectPermission(
		headers,
		issue.projectId,
		"content:write",
	);
	requireTimeTracking(project);

	const mayChange =
		entry.userId === caller.userId ||
		(await auth.userHasPermission(
			caller.userId,
			project.spaceId,
			"space:update",
		));
	if (!mayChange) {
		throw new ORPCError("FORBIDDEN", {
			message: "Only a project admin can change someone else's time.",
		});
	}
	return entry;
}

/** An item's logged time, oldest day first. Empty while its project doesn't track time. */
export const findWorkLogs = base
	.input(v.object({ issueId: v.string() }))
	.handler(async ({ input, context }) => {
		const { issue, project } = await requireIssueRead(
			context.headers,
			input.issueId,
		);
		if (project.timeTracking !== 1) return [];

		return (await sql`
			SELECT
				work_log.*,
				auth_user.displayName AS userName,
				auth_user.image AS userImage
			FROM work_log
			LEFT JOIN auth_user ON auth_user.id = work_log.userId
			WHERE work_log.issueId = ${issue.id}
			ORDER BY work_log.day ASC, work_log.createdAt ASC, work_log.rowid ASC
		`) as WorkLogEntry[];
	});

export const createWorkLog = base
	.input(
		v.object({
			issueId: v.string(),
			minutes: Minutes,
			day: Day,
			note: v.optional(Note),
		}),
	)
	.handler(async ({ input, context }) => {
		const caller = await requireUser(context.headers);
		const issue = await findIssueOrThrow(input.issueId);
		const { project } = await requireProjectPermission(
			context.headers,
			issue.projectId,
			"content:write",
		);
		requireTimeTracking(project);

		const now = Date.now();
		const entry: tables["work_log"] = {
			id: crypto.randomUUID(),
			issueId: issue.id,
			userId: caller.userId,
			minutes: input.minutes,
			day: input.day,
			note: input.note ?? null,
			createdAt: now,
			updatedAt: now,
		};
		await sql`INSERT INTO work_log ${sql(entry)}`;

		return (await findEntry(entry.id)) as WorkLogEntry;
	});

export const updateWorkLog = base
	.input(
		v.object({
			id: v.string(),
			minutes: v.optional(Minutes),
			day: v.optional(Day),
			// An empty note clears it; leaving it out keeps it.
			note: v.optional(Note),
		}),
	)
	.handler(async ({ input, context }) => {
		const entry = await requireEntryWrite(context.headers, input.id);

		const next = {
			minutes: input.minutes ?? entry.minutes,
			day: input.day ?? entry.day,
			note: input.note === undefined ? entry.note : input.note,
		};
		if (
			next.minutes !== entry.minutes ||
			next.day !== entry.day ||
			next.note !== entry.note
		) {
			await sql`
				UPDATE work_log
				SET minutes = ${next.minutes}, day = ${next.day}, note = ${next.note},
					updatedAt = ${Date.now()}
				WHERE id = ${entry.id}
			`;
		}

		return (await findEntry(entry.id)) as WorkLogEntry;
	});

export const deleteWorkLog = base
	.input(v.object({ id: v.string() }))
	.handler(async ({ input, context }) => {
		const entry = await requireEntryWrite(context.headers, input.id);
		await sql`DELETE FROM work_log WHERE id = ${entry.id}`;
		return { id: entry.id };
	});
