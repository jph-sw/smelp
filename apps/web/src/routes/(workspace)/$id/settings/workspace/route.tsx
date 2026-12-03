import {
	Activity01Icon,
	FileImportIcon,
	People,
	Setting07Icon,
	WebhookIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import {
	SettingsNav,
	SettingsNavGroup,
	settingsNavLinkClassName,
} from "#/components/settings/nav";
import {
	requireMemberViewer,
	useWorkspaceAccess,
} from "#/lib/workspace-viewer";

export const Route = createFileRoute("/(workspace)/$id/settings/workspace")({
	component: RouteComponent,
	beforeLoad: ({ context: { viewer }, params: { id }, location }) =>
		requireMemberViewer(viewer, id, location.href),
});

function RouteComponent() {
	const { id: workspaceId } = Route.useParams();
	// Guests can't load the activity feed, and only admins can import, so each
	// link shows only to those it works for.
	const { canWrite, canManage } = useWorkspaceAccess();

	return (
		<div className="flex h-full w-full flex-col md:flex-row pointer-coarse:max-lg:flex-col">
			<SettingsNav title="Workspace Settings">
				<SettingsNavGroup label="General">
					<Link
						to="/$id/settings/workspace"
						params={{ id: workspaceId }}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={Setting07Icon} className="size-3.5" />
						General
					</Link>
					<Link
						to="/$id/settings/workspace/members"
						params={{ id: workspaceId }}
						activeOptions={{ exact: true }}
						className={settingsNavLinkClassName}
					>
						<HugeiconsIcon icon={People} className="size-3.5" />
						Members
					</Link>
					{canWrite && (
						<Link
							to="/$id/settings/workspace/activity"
							params={{ id: workspaceId }}
							activeOptions={{ exact: true }}
							className={settingsNavLinkClassName}
						>
							<HugeiconsIcon icon={Activity01Icon} className="size-3.5" />
							Activity
						</Link>
					)}
				</SettingsNavGroup>
				{canManage && (
					<SettingsNavGroup label="Data">
						<Link
							to="/$id/settings/workspace/import"
							params={{ id: workspaceId }}
							activeOptions={{ exact: true }}
							className={settingsNavLinkClassName}
						>
							<HugeiconsIcon icon={FileImportIcon} className="size-3.5" />
							Import from Jira
						</Link>
					</SettingsNavGroup>
				)}
				{canManage && (
					<SettingsNavGroup label="Integrations">
						<Link
							to="/$id/settings/workspace/webhooks"
							params={{ id: workspaceId }}
							activeOptions={{ exact: true }}
							className={settingsNavLinkClassName}
						>
							<HugeiconsIcon icon={WebhookIcon} className="size-3.5" />
							Webhooks
						</Link>
					</SettingsNavGroup>
				)}
			</SettingsNav>
			<div className="flex min-w-0 flex-1 justify-center overflow-y-auto">
				<div className="w-full max-w-5xl px-4 py-8 sm:px-8">
					<Outlet />
				</div>
			</div>
		</div>
	);
}
