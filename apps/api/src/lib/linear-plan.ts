import type { IssuePriority } from "@smelp/db";
import {
	buildPlan,
	clip,
	type Mapping,
	type Plan,
	type PlanContext,
	type SourceProfile,
} from "./import-plan";
import type { LinearIssue, ParsedLinear } from "./linear-csv";

// What makes a Linear CSV import different from other imports. Teams become
// projects, cycles become cycles and Linear projects become modules. The plan
// itself is import-plan.ts.

const LINEAR_PRIORITIES = new Map<string, IssuePriority>([
	["urgent", "urgent"],
	["high", "high"],
	["medium", "medium"],
	["low", "low"],
	["no priority", "none"],
]);

function priorityOf(priority: string | null): IssuePriority {
	return LINEAR_PRIORITIES.get(priority?.trim().toLowerCase() ?? "") ?? "none";
}

export const LINEAR_PROFILE: SourceProfile<LinearIssue> = {
	source: "linear",
	name: "Linear",
	// Linear has no item types. Its default "Bug" label is the closest thing.
	typeOf: (issue) =>
		issue.labels.some((label) => label.trim().toLowerCase() === "bug")
			? "bug"
			: "task",
	priorityOf: (issue) => priorityOf(issue.priority),
	// Descriptions are Markdown already, which is what smelp stores.
	rewrite: (text) => text,
	footerLines: (issue) => {
		const lines: string[] = [];
		if (
			issue.priority &&
			!LINEAR_PRIORITIES.has(issue.priority.toLowerCase())
		) {
			lines.push(`Priority: ${clip(issue.priority, 100)}`);
		}
		if (issue.projectMilestone) {
			lines.push(
				`Linear project milestone: ${clip(issue.projectMilestone, 100)}`,
			);
		}
		if (issue.archived) lines.push("Archived in Linear");
		return lines;
	},
};

/**
 * Without the importer's own sprint choices, every cycle comes across on the days the
 * export gives it. Once they send choices (even none), those are what counts, so a
 * cycle they switched off stays off.
 */
export function buildLinearPlan(
	parsed: ParsedLinear,
	mapping: Mapping,
	ctx: PlanContext,
): Plan {
	return buildPlan(
		parsed,
		{
			...mapping,
			sprints: mapping.sprints ?? Object.fromEntries(parsed.cycleDates),
		},
		ctx,
		LINEAR_PROFILE,
	);
}
