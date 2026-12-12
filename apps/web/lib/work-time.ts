const UNITS = { w: 5 * 8 * 60, d: 8 * 60, h: 60, m: 1 } as const;
const PART = /(\d+(?:[.,]\d+)?)\s*([wdhm])/g;

/**
 * Minutes in a duration typed like `1h 30m`, `1.5h`, `2d` or `45m`, where a
 * day is 8 hours and a week 5 days, as in Jira. A bare number is minutes.
 * Null when the text isn't a positive duration.
 */
export function parseDuration(text: string): number | null {
	const input = text.trim().toLowerCase();
	if (/^\d+$/.test(input)) {
		const minutes = Number(input);
		return minutes > 0 ? minutes : null;
	}
	if (!/^(\s*\d+(?:[.,]\d+)?\s*[wdhm])+\s*$/.test(input)) return null;
	let minutes = 0;
	for (const [, amount = "", unit] of input.matchAll(PART)) {
		minutes +=
			Number(amount.replace(",", ".")) * UNITS[unit as keyof typeof UNITS];
	}
	const rounded = Math.round(minutes);
	return rounded > 0 ? rounded : null;
}

/** Minutes as hours and minutes, like `1h 30m`, `2h` or `45m`. */
export function formatMinutes(minutes: number): string {
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours === 0) return `${rest}m`;
	return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}
