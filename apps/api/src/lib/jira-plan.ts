import type { DefaultIssueTypeName, IssuePriority } from "@smelp/db";
import {
	buildPlan,
	clip,
	isValidWebUrl,
	type Mapping,
	type Plan,
	type PlanContext,
	type SourceProfile,
} from "./import-plan";
import type { JiraIssue, ParsedJira } from "./jira-csv";

// What makes a Jira CSV import different from other imports. The plan itself is
// import-plan.ts.

export type JiraMapping = Mapping & {
	/** Where the Jira site lives, to add a link back on each item. */
	jiraBaseUrl?: string;
};

const JIRA_TYPES = new Map<string, DefaultIssueTypeName>([
	["task", "Task"],
	["bug", "Bug"],
	["story", "Story"],
	["user story", "Story"],
	["epic", "Epic"],
]);

function typeOf(jiraType: string): DefaultIssueTypeName {
	return JIRA_TYPES.get(jiraType.trim().toLowerCase()) ?? "Task";
}

const JIRA_PRIORITIES = new Map<string, IssuePriority>([
	["highest", "urgent"],
	["blocker", "urgent"],
	["critical", "urgent"],
	["high", "high"],
	["major", "high"],
	["medium", "medium"],
	["normal", "medium"],
	["low", "low"],
	["lowest", "low"],
	["minor", "low"],
	["trivial", "low"],
]);

function priorityOf(jiraPriority: string | null): IssuePriority {
	return (
		JIRA_PRIORITIES.get(jiraPriority?.trim().toLowerCase() ?? "") ?? "none"
	);
}

export const JIRA_PROFILE: SourceProfile<JiraIssue> = {
	source: "jira",
	name: "Jira",
	typeOf: (issue) => typeOf(issue.type),
	priorityOf: (issue) => priorityOf(issue.priority),
	// Jira writes mentions as [~accountid:abc123]. There is no way to tell who that is
	// without the export's own user list, so use its name or say so.
	rewrite: (text, names) =>
		text.replace(/\[~(?:accountid:)?([^\]\s]+)\]/g, (_, id: string) =>
			names.has(id) ? `@${names.get(id)}` : "@(Jira user)",
		),
	// Some exports spell out an open item's empty resolution.
	resolutionOf: (issue) =>
		issue.resolution?.trim().toLowerCase() === "unresolved"
			? null
			: issue.resolution,
	footerLines: (issue) => {
		const lines: string[] = [];
		if (
			issue.type &&
			issue.type.trim().toLowerCase() !== typeOf(issue.type).toLowerCase()
		) {
			lines.push(`Jira type: ${clip(issue.type, 100)}`);
		}
		if (
			issue.priority &&
			issue.priority.trim().toLowerCase() !== priorityOf(issue.priority)
		) {
			lines.push(`Priority: ${clip(issue.priority, 100)}`);
		}
		if (issue.attachments > 0) {
			lines.push(`Attachments in Jira (not imported): ${issue.attachments}`);
		}
		return lines;
	},
};

export function buildJiraPlan(
	parsed: ParsedJira,
	mapping: JiraMapping,
	ctx: PlanContext,
): Plan {
	const { jiraBaseUrl, ...rest } = mapping;
	const valid = jiraBaseUrl ? isValidWebUrl(jiraBaseUrl) : true;
	const origin = jiraBaseUrl && valid ? new URL(jiraBaseUrl).origin : null;
	const plan = buildPlan(
		{
			...parsed,
			issues: parsed.issues.map((issue) => ({
				...issue,
				url: origin ? `${origin}/browse/${issue.key}` : null,
			})),
		},
		rest,
		ctx,
		JIRA_PROFILE,
	);
	if (!valid) {
		plan.dryRun.errors.push(
			"The Jira address must be a valid http or https link.",
		);
	}
	return plan;
}
