import {
	Bookmark02Icon,
	Bug02Icon,
	CheckmarkSquare02Icon,
	CircleIcon,
	FlashIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import type { IssueTypeKind, tables } from "@smelp/db";

export type IssueTypeRow = tables["issue_type"];

// A type stores its icon by Hugeicons name and its color by palette name.
// These are the ones types can use; anything else draws as a plain circle.
const ICONS: Record<string, IconSvgElement> = {
	CheckmarkSquare02Icon,
	Bug02Icon,
	Bookmark02Icon,
	FlashIcon,
};

const COLORS: Record<string, string> = {
	sky: "text-sky-600 dark:text-sky-400",
	red: "text-red-600 dark:text-red-400",
	emerald: "text-emerald-600 dark:text-emerald-400",
	violet: "text-violet-600 dark:text-violet-400",
};

export type IssueTypeInfo = {
	label: string;
	icon: IconSvgElement;
	className: string;
	kind: IssueTypeKind | undefined;
};

/** How to draw a type by name from a project's types, matching without case. */
export function issueTypeInfo(
	types: readonly Pick<IssueTypeRow, "name" | "icon" | "color" | "kind">[],
	name: string,
): IssueTypeInfo {
	const lower = name.toLowerCase();
	const type = types.find((t) => t.name.toLowerCase() === lower);
	return {
		label: type?.name ?? name,
		icon: (type && ICONS[type.icon]) ?? CircleIcon,
		className: (type && COLORS[type.color]) ?? "text-muted-foreground",
		kind: type?.kind,
	};
}

/** The project's type of that name, in any case. */
export function findIssueType<T extends Pick<IssueTypeRow, "name">>(
	types: readonly T[],
	name: string | null | undefined,
): T | undefined {
	if (!name) return undefined;
	const lower = name.toLowerCase();
	return types.find((type) => type.name.toLowerCase() === lower);
}
