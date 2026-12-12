import type { CustomFieldType, ForgeProvider } from "@smelp/db";

// Every event is saved to activity_logs and shown in the workspace feed, so a
// payload carries the names the feed needs to read well after the subject is
// renamed or deleted. Events about something inside a project carry its
// projectId, which the feed uses to decide who may see them. Payloads never
// hold secrets, tokens or long text like descriptions.
type Event<T extends string, P, Actor extends string | null = string> = {
	type: T;
	workspaceId: string;
	actorId: Actor;
	entityId: string;
	payload: P;
};

type IssueRef = { projectId: string; title: string };
// Carries the link's title (never its URL, which can hold a token).
type LinkChange = IssueRef & {
	field: "link";
	oldValue: string | null;
	newValue: string | null;
};
// From a forge's webhook, so no smelp user did it. provider names the forge and
// githubLogin who did it there, whichever forge that is. newValue is the pull
// request's number, or a GitLab merge request's.
type ForgeActor = { provider: ForgeProvider; githubLogin: string | null };
type PullRequestChange = IssueRef &
	ForgeActor & {
		field: "pull_request";
		oldValue: null;
		newValue: string;
		repo: string;
	};
type PullRequestUnlink = IssueRef &
	ForgeActor & {
		field: "pull_request";
		oldValue: string;
		newValue: null;
		repo: string;
	};
// The ids say which cycle it was even after a rename; the names keep the log readable.
type CycleChange = IssueRef & {
	field: "cycle";
	oldValue: string | null;
	newValue: string | null;
	oldCycleId: string | null;
	newCycleId: string | null;
};
type StatusChangePayload = IssueRef & {
	field: "status";
	oldValue: string;
	newValue: string;
	oldName: string | null;
	newName: string | null;
};
type AssigneeChangePayload = IssueRef & {
	field: "assignee";
	oldValue: string | null;
	newValue: string | null;
	oldName: string | null;
	newName: string | null;
};
type FieldChangePayload = IssueRef & {
	// For "module" the values are names, kept so the log reads well after a rename or delete.
	// For "dueDate" they are days as YYYY-MM-DD.
	// For "estimate" they are story points, numbers written as strings.
	// For "resolution" they are names, like module's.
	field:
		| "title"
		| "type"
		| "priority"
		| "parent"
		| "module"
		| "dueDate"
		| "estimate"
		| "resolution";
	oldValue: string | null;
	newValue: string | null;
};
type LabelChangePayload = IssueRef & {
	field: "label";
	// The label's name, kept so the log reads well after a rename or delete.
	oldValue: string | null;
	newValue: string | null;
};
/**
 * The automation rule that made a change. depth counts the rules in the chain
 * so far, this one included, so a chain stops at a set depth. ruleIds names
 * them, and visited holds "ruleId:issueId" for each run, so a rule never runs
 * for the same item twice in a chain but can climb from a parent to its parent.
 */
export type AutomationRef = {
	ruleId: string;
	ruleName: string;
	depth: number;
	ruleIds: string[];
	visited: string[];
};
type Automated = { automation: AutomationRef };
type MemberRef = { userId: string; userName: string | null; role: string };
type RoleChange = Omit<MemberRef, "role"> & {
	field: "role";
	oldValue: string;
	newValue: string;
};

export type ProjectChange =
	| "name"
	| "description"
	| "icon"
	| "access"
	| "boardOpensOnCurrentCycle"
	| "intake"
	| "anonymousIntake"
	| "timeTracking"
	| "lead"
	| "defaultAssignee";
export type ModuleChange = "name" | "description" | "lead" | "targetDate";
export type StateChange =
	| "name"
	| "color"
	| "group"
	| "isDefault"
	| "wipLimit"
	| "requiredFields";
export type LabelChange = "name" | "color";

export type DomainEvent =
	// addedMentions: people the new item's description mentions.
	| Event<"issue.created", IssueRef & { addedMentions: string[] }>
	// A copy names the item it was duplicated from.
	| Event<"issue.created", IssueRef & { field: "duplicate"; relatedId: string }>
	| Event<"issue.status_changed", StatusChangePayload>
	// A project's forge rule moved the item when a pull request opened or
	// merged, so no smelp user did it.
	| Event<"issue.status_changed", StatusChangePayload & ForgeActor, null>
	| Event<"issue.assigned", AssigneeChangePayload>
	| Event<"issue.updated", FieldChangePayload>
	| Event<
			"issue.updated",
			// Descriptions can be long, so only the people the edit mentions who the
			// description didn't mention before are kept.
			IssueRef & {
				field: "description";
				oldValue: null;
				newValue: null;
				addedMentions: string[];
			}
	  >
	| Event<"issue.updated", CycleChange>
	| Event<"issue.deleted", IssueRef>
	| Event<"issue.restored", IssueRef>
	// The item moved to projectId and got a new key, which is the event's entityId.
	| Event<
			"issue.moved",
			IssueRef & {
				field: "project";
				oldValue: string;
				newValue: string;
				oldProjectId: string;
			}
	  >
	| Event<
			"issue.attachment_added",
			IssueRef & {
				field: "attachment";
				oldValue: null;
				newValue: string;
			}
	  >
	| Event<
			"issue.attachment_removed",
			IssueRef & {
				field: "attachment";
				oldValue: string;
				newValue: null;
			}
	  >
	| Event<
			"issue.relation_added" | "issue.relation_removed",
			IssueRef & {
				field: "relation";
				// The relation as seen from this issue, e.g. "blocks" or "blocked_by".
				oldValue: string | null;
				newValue: string | null;
				relatedId: string;
			}
	  >
	| Event<"issue.label_added" | "issue.label_removed", LabelChangePayload>
	// A custom field's value was set, changed or cleared. oldValue and newValue are
	// the values as words (option names, a person's name, "Yes"/"No"), kept so the
	// log reads well after a rename. oldRaw and newRaw are the stored values.
	// reason "moved": a move to another project dropped the value.
	| Event<
			"issue.custom_field_changed",
			IssueRef & {
				field: "custom_field";
				fieldId: string;
				fieldName: string;
				fieldType: CustomFieldType;
				oldValue: string | null;
				newValue: string | null;
				oldRaw: string | number | boolean | string[] | null;
				newRaw: string | number | boolean | string[] | null;
				reason?: "moved";
			}
	  >
	// A release was added to an item or taken off it. field says which list,
	// "fixRelease" or "affectsRelease". The values are the release's name, kept so
	// the log reads well after a rename or delete. reason "moved": a move to
	// another project dropped it, because the target has no release of that name;
	// "deleted": the release itself was deleted.
	| Event<
			"issue.release_added" | "issue.release_removed",
			IssueRef & {
				field: "fixRelease" | "affectsRelease";
				oldValue: string | null;
				newValue: string | null;
				releaseId: string;
				reason?: "moved" | "deleted";
			}
	  >
	| Event<"issue.link_added", LinkChange>
	| Event<"issue.link_updated", LinkChange>
	| Event<"issue.link_removed", LinkChange>
	| Event<
			"issue.pull_request_linked" | "issue.pull_request_merged",
			PullRequestChange,
			null
	  >
	| Event<"issue.pull_request_unlinked", PullRequestUnlink, null>
	// A forge's pull request rule would have moved the item, but the project
	// doesn't allow that move, so the item stayed in oldValue.
	| Event<"issue.status_change_skipped", StatusChangePayload & ForgeActor, null>
	// An approver approved or declined an item in a state that needs sign-off.
	// newName is the state's name then; comment is why, when declining.
	| Event<
			"issue.approval_decided",
			IssueRef & {
				field: "approval";
				oldValue: null;
				newValue: "approved" | "declined";
				stateId: string;
				newName: string | null;
				comment: string | null;
			}
	  >
	| Event<"comment.created", IssueRef & { issueId: string }>
	// A project's automation rule made the change, so no smelp user did it.
	| Event<"issue.status_changed", StatusChangePayload & Automated, null>
	| Event<"issue.assigned", AssigneeChangePayload & Automated, null>
	| Event<"issue.updated", FieldChangePayload & Automated, null>
	| Event<"issue.updated", CycleChange & Automated, null>
	| Event<
			"issue.label_added" | "issue.label_removed",
			LabelChangePayload & Automated,
			null
	  >
	| Event<"comment.created", IssueRef & { issueId: string } & Automated, null>
	| Event<
			"comment.updated",
			// People the edit mentions who the comment didn't mention before.
			IssueRef & { issueId: string; addedMentions: string[] }
	  >
	| Event<"auth.signin", { sessionId: string; username: string }>
	| Event<"auth.signup", { sessionId: string; username: string }>
	| Event<"workspace.created", { name: string }>
	| Event<
			"workspace.deleted",
			// Who belonged to it, since that can't be checked once it's gone.
			{ name: string; memberIds: string[] }
	  >
	| Event<
			"project.created",
			{
				projectId: string;
				name: string;
				// Set when the project was brought in from elsewhere: one event per
				// project, however many work items came with it.
				source?: string;
				itemCount?: number;
			}
	  >
	| Event<
			"project.updated",
			{
				projectId: string;
				name: string;
				oldName: string;
				access: "public" | "private";
				changes: ProjectChange[];
			}
	  >
	| Event<
			"project.deleted",
			{
				projectId: string;
				name: string;
				access: "public" | "private";
				// Who could see the project, since it can't be checked once it's gone.
				memberIds: string[];
			}
	  >
	| Event<
			"project.archived",
			{ projectId: string; name: string; access: "public" | "private" }
	  >
	| Event<
			"project.unarchived",
			{ projectId: string; name: string; access: "public" | "private" }
	  >
	| Event<"project.member_added", MemberRef & { projectId: string }>
	| Event<"project.member_removed", MemberRef & { projectId: string }>
	| Event<"project.member_role_changed", RoleChange & { projectId: string }>
	| Event<
			"state.created",
			{ projectId: string; projectName: string; name: string; group: string }
	  >
	| Event<
			"state.updated",
			{
				projectId: string;
				projectName: string;
				name: string;
				oldName: string;
				group: string;
				changes: StateChange[];
			}
	  >
	| Event<
			"state.deleted",
			{
				projectId: string;
				projectName: string;
				name: string;
				// The burn-up reads it to place items on days before the state was deleted.
				group: string;
				movedToName: string;
			}
	  >
	| Event<"state.reordered", { projectId: string; projectName: string }>
	| Event<
			"module.created",
			{ projectId: string; projectName: string; name: string }
	  >
	| Event<
			"module.updated",
			{
				projectId: string;
				projectName: string;
				name: string;
				oldName: string;
				changes: ModuleChange[];
			}
	  >
	| Event<
			"module.deleted",
			{ projectId: string; projectName: string; name: string }
	  >
	// A release was marked released. The date is its release date then, as
	// YYYY-MM-DD, or null when it was released without one.
	| Event<
			"release.released",
			{
				projectId: string;
				projectName: string;
				name: string;
				releaseDate: string | null;
			}
	  >
	| Event<
			"label.created",
			{ projectId: string; projectName: string; name: string }
	  >
	| Event<
			"label.updated",
			{
				projectId: string;
				projectName: string;
				name: string;
				oldName: string;
				changes: LabelChange[];
			}
	  >
	| Event<
			"label.deleted",
			{ projectId: string; projectName: string; name: string }
	  >
	// A report reached the project's triage queue. A visitor's report has no
	// actor. The title is the reporter's, kept so the event reads on its own.
	| Event<
			"intake_report.created",
			{ projectId: string; projectName: string; title: string },
			string | null
	  >
	| Event<"workspace.member_invited", { email: string | null; role: string }>
	| Event<"workspace.member_joined", MemberRef>
	| Event<"workspace.member_role_changed", RoleChange>
	| Event<"workspace.member_removed", MemberRef>;

export type DomainEventType = DomainEvent["type"];
