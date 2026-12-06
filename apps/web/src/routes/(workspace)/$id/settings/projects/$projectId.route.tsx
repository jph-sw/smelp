import {
	Delete02Icon,
	FlashIcon,
	GitBranchIcon,
	InputTextIcon,
	LayerIcon,
	People,
	Setting07Icon,
	Tag01Icon,
	Task01Icon,
	WebhookIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import {
	SettingsNav,
	SettingsNavGroup,
	settingsNavLinkClassName,
} from "#/components/settings/nav";
import { requireMemberViewer } from "#/lib/workspace-viewer";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/projects/$projectId",
)({
	component: RouteComponent,
	beforeLoad: ({ context: { viewer }, params: { id }, location }) =>
		requireMemberViewer(viewer, id, location.href),
});

function RouteComponent() {
	const { id: workspaceId, projectId } = Route.useParams();
	const params = { id: workspaceId, projectId };

	return (
		<div className="flex h-full w-full flex-col md:flex-row pointer-coarse:max-lg:flex-col">
			<SettingsNav title="Project Settings">
				<SettingsNavGroup label="General">
					<Link
						to="/$id/settings/projects/$projectId"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={Setting07Icon} className="size-3.5" />
						General
					</Link>
					<Link
						to="/$id/settings/projects/$projectId/members"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={People} className="size-3.5" />
						Members
					</Link>
					<Link
						to="/$id/settings/projects/$projectId/states"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={LayerIcon} className="size-3.5" />
						States
					</Link>
					<Link
						to="/$id/settings/projects/$projectId/labels"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={Tag01Icon} className="size-3.5" />
						Labels
					</Link>
					<Link
						to="/$id/settings/projects/$projectId/fields"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={InputTextIcon} className="size-3.5" />
						Fields
					</Link>
					<Link
						to="/$id/settings/projects/$projectId/templates"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={Task01Icon} className="size-3.5" />
						Templates
					</Link>
					<Link
						to="/$id/settings/projects/$projectId/github"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={GitBranchIcon} className="size-3.5" />
						Repositories
					</Link>
					<Link
						to="/$id/settings/projects/$projectId/webhooks"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={WebhookIcon} className="size-3.5" />
						Webhooks
					</Link>
					<Link
						to="/$id/settings/projects/$projectId/automation"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={FlashIcon} className="size-3.5" />
						Automation
					</Link>
					<Link
						to="/$id/settings/projects/$projectId/trash"
						params={params}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={Delete02Icon} className="size-3.5" />
						Trash
					</Link>
				</SettingsNavGroup>
			</SettingsNav>
			<div className="flex min-w-0 flex-1 justify-center overflow-y-auto">
				<div className="w-full max-w-5xl px-4 py-8 sm:px-8">
					<Outlet />
				</div>
			</div>
		</div>
	);
}
