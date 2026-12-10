import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { call, ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import * as v from "valibot";
import {
	requireNotArchived,
	requireProjectPermission,
	requireUser,
} from "../lib/access";
import { notifyTriagers } from "../lib/intake-notifications";
import { displayNameOf } from "../lib/names";
import { enforceRateLimit, RateLimiter } from "../lib/rate-limit";
import { watch } from "../lib/watchers";
import { base } from "../orpc";
import { createIssue } from "./issue";

const sql = new DB().sqlite;

const HOUR = 60 * 60 * 1000;
const reportsByUser = new RateLimiter(5, HOUR);
const reportsByIp = new RateLimiter(20, HOUR);
// Visitors have no account to count against, so their address gets far fewer.
const visitorReportsByIp = new RateLimiter(3, HOUR);

// A visitor's form carries a token from when it opened, and a report sent sooner
// than this after is refused: people take longer than that to write one.
export const MIN_FORM_MS = 3_000;
const MAX_FORM_MS = 24 * HOUR;
// Lives as long as the process, so a form left open across a restart has to be
// reopened. That's rare, and saves a secret to configure.
const formKey = randomBytes(32);

const formSignature = (projectId: string, issuedAt: number) =>
	createHmac("sha256", formKey).update(`${projectId}:${issuedAt}`).digest();

export function formToken(projectId: string, issuedAt = Date.now()) {
	return `${issuedAt}.${formSignature(projectId, issuedAt).toString("base64url")}`;
}

function requireFreshFormToken(projectId: string, token: string | undefined) {
	const [issued, signature] = (token ?? "").split(".");
	const issuedAt = Number(issued);
	const given = Buffer.from(signature ?? "", "base64url");
	const expected = Number.isSafeInteger(issuedAt)
		? formSignature(projectId, issuedAt)
		: null;
	const age = Date.now() - issuedAt;
	if (
		!expected ||
		given.length !== expected.length ||
		!timingSafeEqual(given, expected) ||
		age > MAX_FORM_MS
	) {
		throw new ORPCError("BAD_REQUEST", {
			message: "This form has expired. Close it and open it again.",
		});
	}
	if (age < MIN_FORM_MS) {
		throw new ORPCError("BAD_REQUEST", {
			message: "That was quick. Wait a moment and send it again.",
		});
	}
}

const NonEmpty = v.pipe(v.string(), v.minLength(1));
// Shorter than a work item allows, so the attribution still fits once accepted.
const MAX_REPORT_DESCRIPTION = 5_000;
const Title = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120));
const Description = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(MAX_REPORT_DESCRIPTION),
);

export type IntakeReport = tables["intake_report"] & {
	/** NULL for a visitor who wasn't signed in. */
	reporterName: string | null;
};

async function requireReport(id: string) {
	const report = (await sql`SELECT * FROM intake_report WHERE id = ${id}`)[0] as
		| tables["intake_report"]
		| undefined;
	if (!report) throw new ORPCError("NOT_FOUND");
	return report;
}

// Triage is the project's own work, so it takes someone who can change work items.
// A report nobody may review is answered like one that doesn't exist.
async function requireReviewableReport(headers: Headers, id: string) {
	await requireUser(headers);
	const report = await requireReport(id);
	const { caller, project } = await requireProjectPermission(
		headers,
		report.projectId,
		"content:write",
	);
	return { caller, project, report };
}

const pendingOnly = () =>
	new ORPCError("CONFLICT", {
		message: "Someone has already accepted or declined this report.",
	});

async function requireIntakeProject(headers: Headers, projectId: string) {
	const { viewer, project } = await requireProjectPermission(
		headers,
		projectId,
		"space:read",
		{ public: true },
	);
	const caller = viewer.kind === "user" ? { userId: viewer.userId } : null;
	if (project.intake !== 1) {
		throw new ORPCError("FORBIDDEN", {
			message: "This project doesn't take reports.",
		});
	}
	requireNotArchived(project);
	if (!caller && project.anonymousIntake !== 1) {
		throw new ORPCError("UNAUTHORIZED", {
			message: "Sign in to send a report to this project.",
		});
	}
	return { caller, project };
}

/** Starts a report form. A visitor's report must carry the token, sent no sooner than a few seconds later. */
export const openReportForm = base
	.input(v.object({ projectId: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { project } = await requireIntakeProject(
			context.headers,
			input.projectId,
		);
		return { token: formToken(project.id) };
	});

/**
 * Sends a report to a project that takes them. Anyone signed in who can read the
 * project may, and visitors too where the project allows it.
 */
export const submitReport = base
	.input(
		v.object({
			projectId: NonEmpty,
			title: Title,
			description: Description,
			/** From openReportForm. Visitors need it; signed-in people don't. */
			formToken: v.optional(v.string()),
			/** Hidden from people by the form, so only a bot fills it in. */
			website: v.optional(v.string()),
		}),
	)
	.handler(async ({ input, context }) => {
		const { caller, project } = await requireIntakeProject(
			context.headers,
			input.projectId,
		);
		if (input.website) {
			throw new ORPCError("BAD_REQUEST", {
				message: "This report can't be sent.",
			});
		}
		if (caller) {
			enforceRateLimit(reportsByUser, caller.userId);
		} else {
			requireFreshFormToken(project.id, input.formToken);
			enforceRateLimit(visitorReportsByIp, context.ip);
		}
		enforceRateLimit(reportsByIp, context.ip);

		const row: tables["intake_report"] = {
			id: crypto.randomUUID(),
			projectId: project.id,
			reporterId: caller?.userId ?? null,
			title: input.title,
			description: input.description,
			status: "pending",
			issueId: null,
			reviewedBy: null,
			reviewedAt: null,
			createdAt: Date.now(),
		};
		await sql`INSERT INTO intake_report ${sql(row)}`;
		await notifyTriagers(project, row);
		eventBus.emit({
			type: "intake_report.created",
			workspaceId: project.workspaceId,
			actorId: row.reporterId,
			entityId: row.id,
			payload: {
				projectId: project.id,
				projectName: project.name,
				title: row.title,
			},
		});
		return { id: row.id };
	});

/** The project's triage queue: reports nobody has accepted or declined yet, oldest first. */
export const findReports = base
	.input(v.object({ projectId: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { project } = await requireProjectPermission(
			context.headers,
			input.projectId,
			"content:read",
		);
		return (await sql`
			SELECT intake_report.*, auth_user.displayName AS reporterName
			FROM intake_report
			LEFT JOIN auth_user ON auth_user.id = intake_report.reporterId
			WHERE intake_report.projectId = ${project.id}
				AND intake_report.status = 'pending'
			ORDER BY intake_report.createdAt, intake_report.id
		`) as IntakeReport[];
	});

// Where an accepted report lands: the first backlog column, or else the column
// new work items go to.
async function backlogStateOf(projectId: string) {
	const state = (
		await sql`
			SELECT id FROM state WHERE projectId = ${projectId}
			ORDER BY "group" = 'backlog' DESC, isDefault DESC, position, id
			LIMIT 1
		`
	)[0] as Pick<tables["state"], "id"> | undefined;
	if (!state) {
		throw new ORPCError("BAD_REQUEST", {
			message: "This project has no states to put the report in.",
		});
	}
	return state.id;
}

/** Turns a report into a work item in the project's backlog. A signed-in reporter watches it. */
export const acceptReport = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { caller, project, report } = await requireReviewableReport(
			context.headers,
			input.id,
		);

		// Claimed first, so two members accepting at once make one work item.
		const claimed = await sql`
			UPDATE intake_report
			SET status = 'accepted', reviewedBy = ${caller.userId}, reviewedAt = ${Date.now()}
			WHERE id = ${report.id} AND status = 'pending'
			RETURNING id
		`;
		if (claimed.length === 0) throw pendingOnly();

		let issue: tables["issue"];
		try {
			const reporter = report.reporterId
				? ((await displayNameOf(report.reporterId)) ?? "someone")
				: "a visitor";
			const attribution = `Reported by ${reporter} through intake.`;
			issue = await call(
				createIssue,
				{
					title: report.title,
					description: report.description
						? `${report.description}\n\n${attribution}`
						: attribution,
					state: await backlogStateOf(project.id),
					workspaceId: project.workspaceId,
					projectId: project.id,
				},
				// A report has only a title and a description, so it lands in the
				// backlog even when that state requires more; the triager fills them in.
				{ context: { ...context, skipRequiredFields: true } },
			);
		} catch (error) {
			await sql`
				UPDATE intake_report
				SET status = 'pending', reviewedBy = NULL, reviewedAt = NULL
				WHERE id = ${report.id}
			`;
			throw error;
		}

		await sql`UPDATE intake_report SET issueId = ${issue.id} WHERE id = ${report.id}`;
		await watch(issue.id, [report.reporterId]);
		return { id: report.id, issueId: issue.id };
	});

/** Closes a report without making a work item. */
export const declineReport = base
	.input(v.object({ id: NonEmpty }))
	.handler(async ({ input, context }) => {
		const { caller, report } = await requireReviewableReport(
			context.headers,
			input.id,
		);
		const declined = await sql`
			UPDATE intake_report
			SET status = 'declined', reviewedBy = ${caller.userId}, reviewedAt = ${Date.now()}
			WHERE id = ${report.id} AND status = 'pending'
			RETURNING id
		`;
		if (declined.length === 0) throw pendingOnly();
		return { id: report.id };
	});
