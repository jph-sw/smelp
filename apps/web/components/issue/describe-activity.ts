import type { ProjectMember, tables } from "@smelp/db";
import { formatDay } from "#/lib/day";
import { pullRequestPhrase } from "#/lib/forges";
import { issuePriorityLabel } from "#/lib/issue-priorities";
import { issueTypeLabel } from "#/lib/issue-types";
import { formatPoints } from "#/lib/points";
import { RELATION_PHRASES } from "#/lib/relations";

const relatedLabel = (entry: { relatedId?: string | null }) =>
	entry.relatedId ?? "another work item";

type Activity = {
	relatedId?: string | null;
	action: string;
	field: string | null;
	oldValue: string | null;
	newValue: string | null;
	oldName?: string | null;
	newName?: string | null;
	provider?: string | null;
	fieldName?: string | null;
	fieldType?: string | null;
	reason?: string | null;
	comment?: string | null;
};

// A custom field change, from the names and words the log kept.
function describeFieldChange(entry: Activity) {
	const name = entry.fieldName ?? "a field";
	const words = (value: string | null) =>
		value !== null && entry.fieldType === "date" ? formatDay(value) : value;
	if (entry.reason === "moved") {
		return `dropped ${name} (${words(entry.oldValue)}) in the move: the new project has no matching field`;
	}
	if (entry.newValue === null) return `cleared ${name}`;
	if (entry.fieldType === "checkbox") {
		return `${entry.newValue === "Yes" ? "checked" : "unchecked"} ${name}`;
	}
	return `set ${name} to ${words(entry.newValue)}`;
}

// A fix or affected release added or taken off, by the name the log kept.
function describeReleaseChange(entry: Activity) {
	const list =
		entry.field === "affectsRelease" ? "affected release" : "fix release";
	const name = entry.newValue ?? entry.oldValue;
	if (entry.reason === "deleted") {
		return `deleted the release ${name}, taking it off this work item`;
	}
	if (entry.reason === "moved") {
		return `dropped the ${list} ${name} in the move: the new project has no release with that name`;
	}
	return entry.action === "issue.release_added"
		? `added the ${list} ${name}`
		: `removed the ${list} ${name}`;
}

export function describeActivity(
	entry: Activity,
	states: tables["state"][],
	members: ProjectMember[],
) {
	const stateName = (id: string | null, loggedName?: string | null) =>
		states.find((state) => state.id === id)?.name ??
		loggedName ??
		"a deleted state";
	const memberName = (id: string | null) =>
		members.find((member) => member.userId === id)?.displayName ??
		"a former member";

	switch (entry.action) {
		case "created":
			return entry.field === "duplicate"
				? `duplicated this from ${relatedLabel(entry)}`
				: "created this work item";
		case "status_changed":
			return `moved this from ${stateName(entry.oldValue, entry.oldName)} to ${stateName(entry.newValue, entry.newName)}`;
		case "issue.status_change_skipped":
			return `couldn't move this from ${stateName(entry.oldValue, entry.oldName)} to ${stateName(entry.newValue, entry.newName)}: the project doesn't allow that move`;
		case "assigned":
			return entry.newValue
				? `assigned this to ${memberName(entry.newValue)}`
				: `unassigned ${memberName(entry.oldValue)}`;
		case "issue.updated":
			if (entry.field === "parent") {
				return entry.newValue
					? `made this a sub-item of ${entry.newValue}`
					: "made this a top-level item";
			}
			if (entry.field === "module") {
				return entry.newValue
					? `added this to the module ${entry.newValue}`
					: `removed this from the module ${entry.oldValue ?? "a deleted module"}`;
			}
			if (entry.field === "priority") {
				return `changed the priority to ${issuePriorityLabel(entry.newValue)}`;
			}
			if (entry.field === "type") {
				return `changed the type to ${issueTypeLabel(entry.newValue)}`;
			}
			if (entry.field === "cycle") {
				if (entry.newValue) return `added this to the cycle ${entry.newValue}`;
				return entry.oldValue
					? `removed this from the cycle ${entry.oldValue}`
					: "removed this from its cycle";
			}
			if (entry.field === "dueDate") {
				return entry.newValue
					? `set the due date to ${formatDay(entry.newValue)}`
					: "removed the due date";
			}
			if (entry.field === "estimate") {
				if (entry.newValue === null) return "removed the estimate";
				const points = formatPoints(Number(entry.newValue));
				return entry.oldValue === null
					? `set the estimate to ${points}`
					: `changed the estimate from ${entry.oldValue} to ${points}`;
			}
			if (entry.field === "resolution") {
				return entry.oldValue === null
					? `set the resolution to ${entry.newValue ?? "a deleted resolution"}`
					: `changed the resolution from ${entry.oldValue} to ${entry.newValue ?? "a deleted resolution"}`;
			}
			return entry.field === "title"
				? `renamed this to "${entry.newValue}"`
				: "edited the description";
		case "issue.custom_field_changed":
			return describeFieldChange(entry);
		case "issue.approval_decided": {
			const where = `in ${entry.newName ?? "a deleted state"}`;
			return entry.newValue === "approved"
				? `approved this ${where}`
				: `declined this ${where}${entry.comment ? `: "${entry.comment}"` : ""}`;
		}
		case "issue.moved":
			return `moved this from ${entry.oldValue} to ${entry.newValue}`;
		case "issue.attachment_added":
			return `attached ${entry.newValue ?? "a file"}`;
		case "issue.attachment_removed":
			return `removed ${entry.oldValue ?? "a file"}`;
		case "issue.relation_added":
			return `marked this as ${RELATION_PHRASES[entry.newValue ?? ""] ?? "related to"} ${relatedLabel(entry)}`;
		case "issue.relation_removed":
			return `removed the relation to ${relatedLabel(entry)}`;
		case "issue.label_added":
			return `added the label ${entry.newValue}`;
		case "issue.label_removed":
			return `removed the label ${entry.oldValue}`;
		case "issue.release_added":
		case "issue.release_removed":
			return describeReleaseChange(entry);
		case "issue.link_added":
			return entry.newValue
				? `added the link "${entry.newValue}"`
				: "added a link";
		case "issue.link_updated": {
			const name = entry.newValue ?? entry.oldValue;
			return name ? `edited the link "${name}"` : "edited a link";
		}
		case "issue.link_removed":
			return entry.oldValue
				? `removed the link "${entry.oldValue}"`
				: "removed a link";
		case "issue.pull_request_linked":
			return `linked ${pullRequestPhrase(entry.provider, entry.newValue)}`;
		case "issue.pull_request_merged":
			return `merged ${pullRequestPhrase(entry.provider, entry.newValue)}`;
		case "issue.pull_request_unlinked":
			return `removed this work item from ${pullRequestPhrase(entry.provider, entry.oldValue)}`;
		default:
			return "changed this work item";
	}
}
