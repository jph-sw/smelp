import { createFileRoute } from "@tanstack/react-router";
import { Webhooks } from "#/components/settings/webhooks";
import { usePageTitle } from "#/hooks/use-page-title";
import { webhooksQueryOptions } from "#/lib/data/webhook";
import {
	useWorkspaceAccess,
	workspacePermissions,
} from "#/lib/workspace-viewer";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/workspace/webhooks",
)({
	component: RouteComponent,
	loader: async ({ context: { queryClient, viewer }, params: { id } }) => {
		// Only admins can read the webhooks.
		if (workspacePermissions(viewer).canManage) {
			await queryClient.ensureQueryData(
				webhooksQueryOptions({ workspaceId: id }),
			);
		}
	},
});

function RouteComponent() {
	usePageTitle("Webhooks");
	const { id: workspaceId } = Route.useParams();
	const { canManage } = useWorkspaceAccess();

	if (!canManage) {
		return (
			<p className="text-sm text-muted-foreground">
				Only workspace admins can manage webhooks.
			</p>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			<div className="space-y-1">
				<h1 className="text-lg font-medium">Webhooks</h1>
				<p className="text-sm text-muted-foreground">
					Tell CI, bots and scripts about changes to work items in this
					workspace's public projects. A private project's work items are only
					sent to that project's own webhooks, which its admins add in its
					settings.
				</p>
			</div>
			<Webhooks scope={{ workspaceId }} readOnly={false} />
		</div>
	);
}
