import {
	GitBranchIcon,
	GitCommitIcon,
	GitMergeIcon,
	GitPullRequestClosedIcon,
	GitPullRequestIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { PullRequestState, tables } from "@smelp/db";
import { useSuspenseQuery } from "@tanstack/react-query";
import { githubRefsQueryOptions } from "#/lib/data/github";
import { forgeOf } from "#/lib/forges";
import { cn } from "#/lib/utils";
import { PropertyGroup } from "./property-group";

type GithubRef = tables["issue_github_ref"];

const PULL_REQUEST_STATES: Record<
	PullRequestState,
	{ label: string; icon: IconSvgElement; className: string }
> = {
	open: {
		label: "Open",
		icon: GitPullRequestIcon,
		className: "text-green-700 dark:text-green-400",
	},
	merged: {
		label: "Merged",
		icon: GitMergeIcon,
		className: "text-purple-700 dark:text-purple-400",
	},
	closed: {
		label: "Closed",
		icon: GitPullRequestClosedIcon,
		className: "text-red-700 dark:text-red-400",
	},
};

function describe(ref: GithubRef) {
	switch (ref.kind) {
		case "pull_request": {
			const state = PULL_REQUEST_STATES[ref.state];
			const forge = forgeOf(ref.provider);
			return {
				kind: forge.PullRequest,
				icon: state.icon,
				iconClassName: state.className,
				label: `${forge.prefix}${ref.ref} ${ref.title ?? ""}`.trim(),
				state,
			};
		}
		case "branch":
			return {
				kind: "Branch",
				icon: GitBranchIcon,
				iconClassName: "text-muted-foreground",
				label: ref.ref,
				state: null,
			};
		case "commit":
			return {
				kind: "Commit",
				icon: GitCommitIcon,
				iconClassName: "text-muted-foreground",
				label: `${ref.ref.slice(0, 7)} ${ref.title ?? ""}`.trim(),
				state: null,
			};
	}
}

export function IssueDevelopment({
	issueId,
	className,
}: {
	issueId: string;
	className?: string;
}) {
	const { data: refs } = useSuspenseQuery(githubRefsQueryOptions({ issueId }));

	// Nothing to add by hand: links arrive from the forges on their own.
	if (refs.length === 0) return null;

	// Refs keep their order within each repository, which keeps its first ref's
	// place. The repository is named only when there's more than one.
	const byRepo = new Map<string, GithubRef[]>();
	for (const ref of refs) {
		byRepo.set(ref.repo, [...(byRepo.get(ref.repo) ?? []), ref]);
	}

	return (
		<PropertyGroup title="Development" className={className}>
			<div className="flex flex-col gap-2">
				{[...byRepo].map(([repo, repoRefs]) => (
					<div key={repo} className="flex flex-col">
						{byRepo.size > 1 && (
							<p className="truncate text-xs text-muted-foreground">{repo}</p>
						)}
						<RefList refs={repoRefs} />
					</div>
				))}
			</div>
		</PropertyGroup>
	);
}

function RefList({ refs }: { refs: GithubRef[] }) {
	return (
		<ul className="-mx-2 flex flex-col">
			{refs.map((ref) => {
				const shown = describe(ref);
				return (
					<li key={ref.id}>
						<a
							href={ref.url}
							target="_blank"
							rel="noopener noreferrer"
							title={`${ref.repo}${ref.author ? ` by ${ref.author}` : ""}`}
							className="flex min-h-8 items-center gap-2 rounded-md px-2 hover:bg-accent"
						>
							<HugeiconsIcon
								icon={shown.icon}
								className={cn("size-4 shrink-0", shown.iconClassName)}
								aria-label={shown.kind}
							/>
							<span className="min-w-0 flex-1 truncate">{shown.label}</span>
							{shown.state && (
								<span
									className={cn(
										"shrink-0 text-xs font-medium",
										shown.state.className,
									)}
								>
									{shown.state.label}
								</span>
							)}
						</a>
					</li>
				);
			})}
		</ul>
	);
}
