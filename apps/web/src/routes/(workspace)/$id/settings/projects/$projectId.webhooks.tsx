import { createFileRoute } from "@tanstack/react-router";
import { ArchivedBanner } from "#/components/project/archived-banner";
import { Webhooks } from "#/components/settings/webhooks";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	ensureProjectAccessData,
	useProjectAccess,
} from "#/lib/data/project-members";
import { webhooksQueryOptions } from "#/lib/data/webhook";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/projects/$projectId/webhooks",
)({
	component: RouteComponent,
	loader: async ({
		context: { queryClient, viewer },
		params: { id: workspaceId, projectId },
	}) => {
		const webhooks = () =>
			queryClient.ensureQueryData(
				webhooksQueryOptions({ workspaceId, projectId }),
			);
		// Only project admins can read the webhooks. An instance admin always is
		// one, so theirs load alongside; anyone else's role comes first.
		if (viewer.mode === "instanceAdmin") {
			await Promise.all([
				ensureProjectAccessData(queryClient, projectId),
				webhooks(),
			]);
			return;
		}
		const [, members] = await ensureProjectAccessData(queryClient, projectId);
		const role = members.find(
			(member) => member.userId === viewer.user?.id,
		)?.role;
		if (role === "admin") await webhooks();
	},
});

function RouteComponent() {
	usePageTitle("Webhooks");
	const { id: workspaceId, projectId } = Route.useParams();
	const { canManage, isArchived } = useProjectAccess(projectId);

	if (!canManage) {
		return (
			<p className="text-sm text-muted-foreground">
				Only project admins can manage webhooks.
			</p>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			<div className="space-y-1">
				<h1 className="text-lg font-medium">Webhooks</h1>
				<p className="text-sm text-muted-foreground">
					Tell CI, bots and scripts about changes to this project's work items.
				</p>
			</div>
			{isArchived && <ArchivedBanner />}
			<Webhooks scope={{ workspaceId, projectId }} readOnly={isArchived} />
		</div>
	);
}
