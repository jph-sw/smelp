import { addDays, daySpan } from "./day";
import { localDay } from "./due-date";

export const ZOOMS = ["week", "month", "quarter"] as const;
export type Zoom = (typeof ZOOMS)[number];

export const isZoom = (value: unknown): value is Zoom =>
	ZOOMS.includes(value as Zoom);

/** How wide one day is, in pixels, at each zoom. */
export const DAY_WIDTH: Record<Zoom, number> = {
	week: 28,
	month: 8,
	quarter: 3,
};

export type Span = { start: string; end: string };

/** Whole days from `from` to `day`, negative when `day` comes first. */
export const daysBetween = (from: string, day: string) =>
	daySpan(from, day) - 1;

const dayOf = (time: number) => localDay(new Date(time));

/**
 * When a module runs: from its own creation or its earliest item's, whichever
 * comes first, to its target date. Without a target date it has no end, so it
 * has no bar.
 */
export function moduleSpan(
	module: { id: string; targetDate: string | null; createdAt: number },
	issues: readonly { moduleId?: string | null; createdAt: number }[],
): Span | null {
	if (!module.targetDate) return null;
	const created = issues.reduce(
		(earliest, issue) =>
			issue.moduleId === module.id
				? Math.min(earliest, issue.createdAt)
				: earliest,
		module.createdAt,
	);
	const start = dayOf(created);
	// A target date set in the past still gets a bar, one day long.
	return {
		start: start <= module.targetDate ? start : module.targetDate,
		end: module.targetDate,
	};
}

function startOfWeek(day: string) {
	// 1970-01-05 was a Monday.
	const weekday = (((daysBetween("1970-01-05", day) % 7) + 7) % 7) as number;
	return addDays(day, -weekday);
}

const startOfMonth = (day: string) => `${day.slice(0, 8)}01`;

function startOfQuarter(day: string) {
	const month = Number(day.slice(5, 7));
	const first = month - ((month - 1) % 3);
	return `${day.slice(0, 5)}${String(first).padStart(2, "0")}-01`;
}

function nextMonth(day: string, months: number) {
	const year = Number(day.slice(0, 4));
	const month = Number(day.slice(5, 7)) - 1 + months;
	const y = year + Math.floor(month / 12);
	const m = (month % 12) + 1;
	return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`;
}

const STEP: Record<Zoom, (day: string) => string> = {
	week: (day) => addDays(day, 7),
	month: (day) => nextMonth(day, 1),
	quarter: (day) => nextMonth(day, 3),
};

const ALIGN: Record<Zoom, (day: string) => string> = {
	week: startOfWeek,
	month: startOfMonth,
	quarter: startOfQuarter,
};

/**
 * The days the timeline covers: every span and today, widened to whole weeks,
 * months or quarters, with one more on each side so nothing sits on the edge.
 */
export function timelineRange(
	spans: readonly Span[],
	today: string,
	zoom: Zoom,
): Span {
	let first = today;
	let last = today;
	for (const span of spans) {
		if (span.start < first) first = span.start;
		if (span.end > last) last = span.end;
	}
	const align = ALIGN[zoom];
	const step = STEP[zoom];
	const start = align(addDays(align(first), -1));
	// The day before the period after next, so the last period shows in full.
	const end = addDays(step(step(align(last))), -1);
	return { start, end };
}

export type Tick = { day: string; offset: number };

/** Where each week, month or quarter starts, in days from the range's start. */
export function timelineTicks(range: Span, zoom: Zoom): Tick[] {
	const ticks: Tick[] = [];
	for (let day = range.start; day <= range.end; day = STEP[zoom](day)) {
		ticks.push({ day, offset: daysBetween(range.start, day) });
	}
	return ticks;
}

const midnight = (day: string) => new Date(`${day}T00:00:00Z`);

export function tickLabel(day: string, zoom: Zoom) {
	const date = midnight(day);
	if (zoom === "quarter") {
		return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()}`;
	}
	return new Intl.DateTimeFormat(
		undefined,
		zoom === "week"
			? { month: "short", day: "numeric", timeZone: "UTC" }
			: { month: "short", year: "numeric", timeZone: "UTC" },
	).format(date);
}

/** Where a span sits, in days: its offset from the range's start and its length. */
export const placeSpan = (range: Span, span: Span) => ({
	offset: daysBetween(range.start, span.start),
	length: daySpan(span.start, span.end),
});
