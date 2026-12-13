/**
 * What code relies on a type to mean: an epic groups other items, a bug can
 * name the releases it affects. Every other type is standard.
 */
export const ISSUE_TYPE_KINDS = ["standard", "bug", "epic"] as const;
export type IssueTypeKind = (typeof ISSUE_TYPE_KINDS)[number];

/** A kind of work item in a project, like Task or Bug. Items name it by `name`. */
export type issue_type = {
	id: string;
	projectId: string;
	/** Unique in the project, ignoring case. Items and templates store it in `type`. */
	name: string;
	/** A Hugeicons icon's export name, like "Bug02Icon". */
	icon: string;
	/** A palette color's name, like "red", which the web app draws in both themes. */
	color: string;
	kind: IssueTypeKind;
	position: number;
};

/** The types every project starts with, in this order. The first is a new item's default. */
export const DEFAULT_ISSUE_TYPES = [
	{
		name: "Task",
		icon: "CheckmarkSquare02Icon",
		color: "sky",
		kind: "standard",
	},
	{ name: "Bug", icon: "Bug02Icon", color: "red", kind: "bug" },
	{ name: "Story", icon: "Bookmark02Icon", color: "emerald", kind: "standard" },
	{ name: "Epic", icon: "FlashIcon", color: "violet", kind: "epic" },
] as const satisfies readonly Omit<
	issue_type,
	"id" | "projectId" | "position"
>[];

/** A default type's name, which importers map a source tracker's types to. */
export type DefaultIssueTypeName = (typeof DEFAULT_ISSUE_TYPES)[number]["name"];
