import { addDays } from "./day";

export type CalendarMode = "month" | "week";

// Weeks run Monday to Sunday. Days are YYYY-MM-DD, read as UTC so a day never
// shifts with the viewer's time zone.
const weekday = (day: string) =>
	(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

export const startOfWeek = (day: string) => addDays(day, -weekday(day));

const startOfMonth = (day: string) => `${day.slice(0, 8)}01`;

/** The days the calendar shows around a day, a row per week. */
export function calendarWeeks(mode: CalendarMode, anchor: string): string[][] {
	const week = (start: string) =>
		Array.from({ length: 7 }, (_, index) => addDays(start, index));
	if (mode === "week") return [week(startOfWeek(anchor))];
	const month = anchor.slice(0, 7);
	const weeks: string[][] = [];
	for (
		let start = startOfWeek(startOfMonth(anchor));
		start.slice(0, 7) <= month;
		start = addDays(start, 7)
	) {
		weeks.push(week(start));
	}
	return weeks;
}

/** The day a step back or forward lands on: a week, or the 1st of a month. */
export function shiftAnchor(
	mode: CalendarMode,
	anchor: string,
	step: 1 | -1,
): string {
	if (mode === "week") return addDays(anchor, step * 7);
	const [year, month] = anchor.split("-").map(Number) as [number, number];
	const date = new Date(Date.UTC(year, month - 1 + step, 1));
	return date.toISOString().slice(0, 10);
}

/** The items by due day, in the order given. Items without one are left out. */
export function itemsByDay<T extends { dueDate: string | null }>(
	items: readonly T[],
): Map<string, T[]> {
	const byDay = new Map<string, T[]>();
	for (const item of items) {
		if (!item.dueDate) continue;
		const day = byDay.get(item.dueDate);
		if (day) day.push(item);
		else byDay.set(item.dueDate, [item]);
	}
	return byDay;
}
