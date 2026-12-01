// Keep in sync with apps/api/src/lib/day.ts.
export const MIN_DAY = "1970-01-01";
export const MAX_DAY = "2100-12-31";
export const MAX_CYCLE_DAYS = 366;

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isDayInRange(day: string): boolean {
	if (!DAY_PATTERN.test(day)) return false;
	const date = new Date(`${day}T00:00:00Z`);
	return (
		!Number.isNaN(date.getTime()) &&
		date.toISOString().startsWith(day) &&
		day >= MIN_DAY &&
		day <= MAX_DAY
	);
}

export function daySpan(startDate: string, endDate: string): number {
	return (
		Math.round(
			(Date.parse(`${endDate}T00:00:00Z`) -
				Date.parse(`${startDate}T00:00:00Z`)) /
				DAY_MS,
		) + 1
	);
}

export function addDays(day: string, days: number): string {
	const time = Date.parse(`${day}T00:00:00Z`);
	return new Date(time + days * DAY_MS).toISOString().slice(0, 10);
}

// Dates are whole days. Reading one as local midnight keeps it on the same day
// for everyone, where a timestamp would shift with the time zone.
function localMidnight(day: string) {
	const [year, month, date] = day.split("-").map(Number) as [
		number,
		number,
		number,
	];
	return new Date(year, month - 1, date);
}

export const formatDay = (day: string) =>
	new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
		localMidnight(day),
	);

export const formatShortDay = (day: string) =>
	new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(
		localMidnight(day),
	);
