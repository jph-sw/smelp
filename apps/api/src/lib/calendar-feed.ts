import { DB, type tables } from "@smelp/db";
import * as v from "valibot";
import { readableProjectIds } from "./access";
import { appUrl } from "./app-url";
import { hashSecretToken, SecretTokenInput } from "./tokens";

const sql = new DB().sqlite;

export const CALENDAR_FEED_PATH = "/ics";

export const calendarFeedUrl = (base: string, token: string) =>
	`${base}${CALENDAR_FEED_PATH}/${token}.ics`;

type FeedEvent = {
	uid: string;
	/** Whole days as YYYY-MM-DD, both included. */
	startDate: string;
	endDate: string;
	summary: string;
	url: string;
	lastModified: number;
};

// RFC 5545 text: backslashes, semicolons, commas and line breaks are escaped.
export function escapeText(text: string) {
	return text
		.replace(/\\/g, "\\\\")
		.replace(/;/g, "\\;")
		.replace(/,/g, "\\,")
		.replace(/\r\n|\r|\n/g, "\\n");
}

// Lines longer than 75 octets continue on the next line after a space. A character
// is never split, so multi-byte UTF-8 stays whole.
export function foldLine(line: string) {
	const lines: string[] = [];
	let current = "";
	let octets = 0;
	for (const char of line) {
		const size = Buffer.byteLength(char);
		if (octets + size > 75) {
			lines.push(current);
			current = " ";
			octets = 1;
		}
		current += char;
		octets += size;
	}
	lines.push(current);
	return lines.join("\r\n");
}

const dateValue = (day: string) => day.replaceAll("-", "");

function dayAfter(day: string) {
	const next = new Date(`${day}T00:00:00Z`);
	next.setUTCDate(next.getUTCDate() + 1);
	return next.toISOString().slice(0, 10);
}

const timestamp = (ms: number) =>
	`${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;

export function renderCalendar(events: FeedEvent[]) {
	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//smelp//Calendar feed//EN",
		"CALSCALE:GREGORIAN",
		"X-WR-CALNAME:smelp",
	];
	for (const event of events) {
		const modified = timestamp(event.lastModified);
		lines.push(
			"BEGIN:VEVENT",
			`UID:${event.uid}`,
			// Without a METHOD, DTSTAMP is when the event last changed, so a client
			// that sees the same UID and stamp knows nothing moved.
			`DTSTAMP:${modified}`,
			`LAST-MODIFIED:${modified}`,
			// All-day events end on the day after their last day.
			`DTSTART;VALUE=DATE:${dateValue(event.startDate)}`,
			`DTEND;VALUE=DATE:${dateValue(dayAfter(event.endDate))}`,
			`SUMMARY:${escapeText(event.summary)}`,
			`URL:${event.url}`,
			`DESCRIPTION:${escapeText(event.url)}`,
			"TRANSP:TRANSPARENT",
			"END:VEVENT",
		);
	}
	lines.push("END:VCALENDAR");
	return `${lines.map(foldLine).join("\r\n")}\r\n`;
}

async function feedOwner(token: string) {
	const row = (
		await sql`SELECT userId FROM calendar_feed WHERE secretHash = ${hashSecretToken(token)}`
	)[0] as Pick<tables["calendar_feed"], "userId"> | undefined;
	return row?.userId ?? null;
}

/** Due dates of the items someone is assigned or watches, and the cycles of their projects. */
export async function feedEvents(userId: string, base: string) {
	const host = new URL(base).hostname;
	const items = (await sql`
		SELECT issue.id, issue.title, issue.dueDate, issue.updatedAt,
			issue.workspaceId, issue.projectId
		FROM issue
		JOIN project ON project.id = issue.projectId
		WHERE issue.dueDate IS NOT NULL
			AND issue.deletedAt IS NULL
			AND project.archivedAt IS NULL
			AND (
				issue.assignee = ${userId}
				OR EXISTS (
					SELECT 1 FROM issue_watcher
					WHERE issue_watcher.issueId = issue.id AND issue_watcher.userId = ${userId}
				)
			)
		ORDER BY issue.dueDate, issue.id
	`) as (Pick<
		tables["issue"],
		"id" | "title" | "updatedAt" | "workspaceId" | "projectId"
	> & { dueDate: string })[];

	// Cycles carry no edit time, so their creation stands in for it.
	const cycles = (await sql`
		SELECT cycle.id, cycle.name, cycle.startDate, cycle.endDate, cycle.createdAt,
			cycle.projectId, project.name AS projectName, project.workspaceId
		FROM cycle
		JOIN project ON project.id = cycle.projectId
		JOIN auth_space_member AS member
			ON member.spaceId = project.spaceId AND member.userId = ${userId}
		WHERE project.archivedAt IS NULL
		ORDER BY cycle.startDate, cycle.id
	`) as (Pick<
		tables["cycle"],
		"id" | "name" | "startDate" | "endDate" | "createdAt" | "projectId"
	> & { projectName: string; workspaceId: string })[];

	const readable = await readableProjectIds({ kind: "user", userId }, [
		...items.map((item) => item.projectId),
		...cycles.map((cycle) => cycle.projectId),
	]);

	const events: FeedEvent[] = [];
	for (const item of items) {
		if (!readable.has(item.projectId)) continue;
		events.push({
			uid: `item-${item.id}@${host}`,
			startDate: item.dueDate,
			endDate: item.dueDate,
			summary: `${item.id} ${item.title}`,
			url: `${base}/${encodeURIComponent(item.workspaceId)}/browse/${encodeURIComponent(item.id)}`,
			lastModified: item.updatedAt,
		});
	}
	for (const cycle of cycles) {
		if (!readable.has(cycle.projectId)) continue;
		events.push({
			uid: `cycle-${cycle.id}@${host}`,
			startDate: cycle.startDate,
			endDate: cycle.endDate,
			summary: `${cycle.projectName}: ${cycle.name}`,
			url: `${base}/${encodeURIComponent(cycle.workspaceId)}/projects/${encodeURIComponent(cycle.projectId)}/cycles/${encodeURIComponent(cycle.id)}`,
			lastModified: cycle.createdAt,
		});
	}
	return events;
}

/** GET /ics/<token>.ics. The token is the only credential, so anything else is not found. */
export async function calendarFeedResponse(request: Request, file: string) {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("Method not allowed", {
			status: 405,
			headers: { Allow: "GET, HEAD" },
		});
	}
	const token = file.endsWith(".ics") ? file.slice(0, -".ics".length) : "";
	const userId =
		v.is(SecretTokenInput, token) && token !== ""
			? await feedOwner(token)
			: null;
	if (userId === null) return new Response("Not found", { status: 404 });

	const base = appUrl(request);
	const body = renderCalendar(await feedEvents(userId, base));
	return new Response(request.method === "HEAD" ? null : body, {
		headers: {
			"Content-Type": "text/calendar; charset=utf-8",
			"Content-Disposition": 'inline; filename="smelp.ics"',
			"Cache-Control": "private, no-store",
		},
	});
}
