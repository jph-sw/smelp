import { CsvError, parseCsv, sniffDelimiter } from "./csv";
import type { ImportData, ImportIssue, ImportProject } from "./import-plan";
import { LIMITS, parseJiraDate } from "./jira-csv";

// Reads a Linear CSV export (Settings > Import/Export > Export CSV) into ImportData.
// Nothing here touches the database. Everything in the file is untrusted text: it is
// only ever stored as text.

export { LIMITS };

export class LinearCsvError extends Error {}

export type LinearIssue = ImportIssue & {
	projectMilestone: string | null;
	archived: boolean;
};

export type ParsedLinear = ImportData<LinearIssue> & {
	/** Cycle name -> its days, from the export's cycle start and end columns. */
	cycleDates: Map<string, { startDate: string; endDate: string }>;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const ISSUE_ID = /^([A-Za-z][A-Za-z0-9_]{0,99})-(\d{1,9})$/;

// Linear writes ISO timestamps. Anything else Date can read is taken too.
function parseTime(value: string): number | null {
	const text = value.trim();
	if (!text) return null;
	const iso = parseJiraDate(text);
	if (iso !== null) return iso;
	const ms = Date.parse(text);
	return Number.isNaN(ms) ? null : ms;
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const LINEAR_PRIORITIES = new Map<string, string>([
	["0", "No priority"],
	["1", "Urgent"],
	["2", "High"],
	["3", "Medium"],
	["4", "Low"],
]);

function parseEstimate(value: string): number | null {
	const match = value.trim().match(/^\d+(?:[.,]\d+)?$/);
	if (!match) return null;
	const points = Number(match[0].replace(",", "."));
	return points <= 1000 ? points : null;
}

export function parseLinearCsv(text: string): ParsedLinear {
	if (text.length > LIMITS.fileChars) {
		throw new LinearCsvError(
			`That file is too large. The limit is ${LIMITS.fileChars / 1024 / 1024} MB.`,
		);
	}

	let rows: string[][];
	try {
		rows = parseCsv(text, {
			delimiter: sniffDelimiter(text),
			maxRows: LIMITS.rows + 1,
			maxColumns: LIMITS.columns,
		});
	} catch (error) {
		if (error instanceof CsvError) {
			throw new LinearCsvError(
				error.message.includes("rows")
					? `That file has more than ${LIMITS.rows} work items. Export one team at a time and import the parts one by one.`
					: error.message,
			);
		}
		throw error;
	}

	const [header, ...data] = rows;
	if (!header) throw new LinearCsvError("That file is empty.");
	const names = header.map((name) => name.trim().toLowerCase());
	const column = (...candidates: string[]) => {
		for (const name of candidates) {
			const index = names.indexOf(name);
			if (index >= 0) return index;
		}
		return -1;
	};

	const idColumn = column("id", "identifier");
	const titleColumn = column("title");
	const statusColumn = column("status");
	const missing = [
		idColumn < 0 && "ID",
		titleColumn < 0 && "Title",
		statusColumn < 0 && "Status",
	].filter(Boolean);
	if (missing.length > 0) {
		throw new LinearCsvError(
			`This doesn't look like a Linear export: the column ${missing.join(", ")} is missing. Export the CSV from Linear's Import/Export settings.`,
		);
	}
	if (data.length === 0) {
		throw new LinearCsvError("That file has a header but no work items.");
	}

	const col = {
		uuid: column("uuid"),
		team: column("team"),
		description: column("description"),
		estimate: column("estimate"),
		priority: column("priority"),
		project: column("project"),
		milestone: column("project milestone"),
		creator: column("creator"),
		assignee: column("assignee"),
		labels: column("labels"),
		cycleNumber: column("cycle number"),
		cycleName: column("cycle name"),
		cycleStart: column("cycle start"),
		cycleEnd: column("cycle end"),
		created: column("created"),
		updated: column("updated"),
		archived: column("archived"),
		dueDate: column("due date"),
		parent: column("parent issue", "parent"),
	};
	const cell = (row: string[], index: number, max = 255) =>
		index < 0 ? "" : (row[index] ?? "").trim().slice(0, max);

	const projects = new Map<string, ImportProject>();
	const issues: LinearIssue[] = [];
	const seen = new Set<string>();
	// Team key -> its cycle label -> its days, to name cycles apart across teams.
	const teamCycles = new Map<
		string,
		Map<string, { startDate: string; endDate: string } | null>
	>();
	const cycleLabelOf = new Map<LinearIssue, string>();
	let badRows = 0;
	let duplicateRows = 0;
	let badDates = 0;

	data.forEach((row) => {
		const match = cell(row, idColumn).match(ISSUE_ID);
		const number = match ? Number(match[2]) : 0;
		if (!match || !Number.isSafeInteger(number) || number < 1) {
			badRows++;
			return;
		}
		const projectKey = (match[1] as string).toUpperCase();
		const key = `${projectKey}-${number}`;
		if (seen.has(key)) {
			duplicateRows++;
			return;
		}
		seen.add(key);

		if (!projects.has(projectKey)) {
			if (projects.size >= LIMITS.projects) {
				throw new LinearCsvError(
					`That file has more than ${LIMITS.projects} teams. Export fewer teams at a time.`,
				);
			}
			projects.set(projectKey, {
				key: projectKey,
				name: cell(row, col.team) || projectKey,
				description: "",
			});
		}

		const time = (index: number) => {
			const value = cell(row, index);
			if (!value) return null;
			const parsed = parseTime(value);
			if (parsed === null) badDates++;
			return parsed;
		};

		const rawPriority = cell(row, col.priority);
		const due = time(col.dueDate);
		const parent = cell(row, col.parent).match(ISSUE_ID);
		const assignee = cell(row, col.assignee) || null;
		const creator = cell(row, col.creator) || null;
		const issue: LinearIssue = {
			key,
			number,
			projectKey,
			id: cell(row, col.uuid) || null,
			summary: cell(row, titleColumn, 1000),
			type: "",
			status: cell(row, statusColumn),
			statusCategory: null,
			priority: LINEAR_PRIORITIES.get(rawPriority) ?? (rawPriority || null),
			description: col.description < 0 ? "" : (row[col.description] ?? ""),
			createdAt: time(col.created),
			updatedAt: time(col.updated),
			dueDate:
				cell(row, col.dueDate).match(/^\d{4}-\d{2}-\d{2}/)?.[0] ??
				(due === null ? null : dayOf(due)),
			estimate: parseEstimate(cell(row, col.estimate)),
			assignee,
			assigneeId: null,
			reporter: creator,
			reporterId: null,
			labels: cell(row, col.labels, 2000)
				.split(",")
				.map((label) => label.trim())
				.filter(Boolean),
			sprints: [],
			milestone: cell(row, col.project) || null,
			parentId: null,
			parentKey: parent
				? `${(parent[1] as string).toUpperCase()}-${Number(parent[2])}`
				: null,
			comments: [],
			links: [],
			projectMilestone: cell(row, col.milestone) || null,
			archived: cell(row, col.archived) !== "",
		};
		issues.push(issue);

		const cycleNumber = cell(row, col.cycleNumber);
		const label = clipName(
			cell(row, col.cycleName) || (cycleNumber ? `Cycle ${cycleNumber}` : ""),
		);
		if (!label) return;
		cycleLabelOf.set(issue, label);
		const start = time(col.cycleStart);
		const end = time(col.cycleEnd);
		// Linear's cycle ends at the moment the next one starts, so its last whole day
		// is the day before.
		const days =
			start !== null && end !== null
				? {
						startDate: dayOf(start),
						endDate: dayOf(Math.max(start, end - DAY_MS)),
					}
				: null;
		const cycles = teamCycles.get(projectKey) ?? new Map();
		if (!cycles.has(label) || (cycles.get(label) === null && days)) {
			cycles.set(label, days);
		}
		teamCycles.set(projectKey, cycles);
	});

	if (issues.length === 0) {
		throw new LinearCsvError(
			"No work items found. The ID column should hold ids like ENG-123.",
		);
	}

	// Cycles belong to a team, so two teams can each have a "Cycle 3" on other days.
	// The importer gives dates per name, so those get the team's key in front.
	const datesByLabel = new Map<string, Set<string>>();
	for (const cycles of teamCycles.values()) {
		for (const [label, days] of cycles) {
			const set = datesByLabel.get(label) ?? new Set();
			set.add(days ? `${days.startDate}|${days.endDate}` : "");
			datesByLabel.set(label, set);
		}
	}
	const nameOf = (projectKey: string, label: string) =>
		(datesByLabel.get(label)?.size ?? 0) > 1
			? clipName(`${projectKey} ${label}`)
			: label;
	const cycleDates = new Map<string, { startDate: string; endDate: string }>();
	for (const [projectKey, cycles] of teamCycles) {
		for (const [label, days] of cycles) {
			if (days) cycleDates.set(nameOf(projectKey, label), days);
		}
	}
	for (const [issue, label] of cycleLabelOf) {
		issue.sprints = [nameOf(issue.projectKey, label)];
	}

	const warnings: string[] = [];
	if (badRows > 0) {
		warnings.push(
			`${badRows} row(s) have no valid ID (like ENG-123) and were skipped.`,
		);
	}
	if (duplicateRows > 0) {
		warnings.push(
			`${duplicateRows} row(s) repeat an ID that appears earlier and were skipped.`,
		);
	}
	if (badDates > 0) {
		warnings.push(
			`${badDates} date(s) were in a format that isn't recognised. Items without a creation date are dated at the time of the import.`,
		);
	}

	return {
		projects: [...projects.values()],
		issues,
		userNames: new Map(),
		warnings,
		cycleDates,
	};
}

// Cycle names are mapping keys, which the API caps at 64 characters.
const clipName = (name: string) => name.slice(0, 64).trim();
