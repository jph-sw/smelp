const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A span of time in the largest unit that keeps it readable: hours under two days, then days. */
export function formatDuration(ms: number): string {
	if (ms < HOUR_MS) return "under an hour";
	if (ms < 2 * DAY_MS) {
		const hours = Math.round(ms / HOUR_MS);
		return `${hours} ${hours === 1 ? "hour" : "hours"}`;
	}
	const days = Math.round((ms / DAY_MS) * 10) / 10;
	return `${days} days`;
}

/** Whole days since a moment, for how long something has been waiting. */
export function daysSince(time: number, now = Date.now()): string {
	const days = Math.floor((now - time) / DAY_MS);
	if (days < 1) return "today";
	return `${days} ${days === 1 ? "day" : "days"}`;
}
