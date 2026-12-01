import * as v from "valibot";

export const MIN_DAY = "1970-01-01";
export const MAX_DAY = "2100-12-31";
export const MAX_CYCLE_DAYS = 366;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A whole calendar day as YYYY-MM-DD, between 1970 and 2100. */
export const Day = v.pipe(
	v.string(),
	v.regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-01-31"),
	v.check((value) => {
		const date = new Date(`${value}T00:00:00Z`);
		return (
			!Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
		);
	}, "That date doesn't exist"),
	v.check(
		(value) => value >= MIN_DAY && value <= MAX_DAY,
		"Use a date between 1970 and 2100",
	),
);

/** Inclusive calendar day count from `startDate` to `endDate`. */
export function daySpan(startDate: string, endDate: string): number {
	return (
		Math.round(
			(Date.parse(`${endDate}T00:00:00Z`) -
				Date.parse(`${startDate}T00:00:00Z`)) /
				DAY_MS,
		) + 1
	);
}
