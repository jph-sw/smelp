import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ArchivedBanner } from "#/components/project/archived-banner";
import { Automation } from "#/components/settings/automation/automation";
import type { RuleContext } from "#/components/settings/automation/registry";
import { usePageTitle } from "#/hooks/use-page-title";
import { automationRulesQueryOptions } from "#/lib/data/automation";
import { cyclesQueryOptions } from "#/lib/data/cycle";
import { labelsQueryOptions } from "#/lib/data/label";
import { modulesQueryOptions } from "#/lib/data/module";
import {
	ensureProjectAccessData,
	useProjectAccess,
} from "#/lib/data/project-members";
import { statesQueryOptions } from "#/lib/data/state";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/projects/$projectId/automation",
)({
	component: RouteComponent,
	loader: async ({
		context: { queryClient, viewer },
		params: { projectId },
	}) => {
		const data = () =>
			Promise.all([
				queryClient.ensureQueryData(automationRulesQueryOptions({ projectId })),
				queryClient.ensureQueryData(statesQueryOptions({ projectId })),
				queryClient.ensureQueryData(labelsQueryOptions({ projectId })),
				queryClient.ensureQueryData(cyclesQueryOptions({ projectId })),
				queryClient.ensureQueryData(modulesQueryOptions({ projectId })),
			]);
		// Only project admins can read the rules, as with webhooks.
		if (viewer.mode === "instanceAdmin") {
			await Promise.all([
				ensureProjectAccessData(queryClient, projectId),
				data(),
			]);
			return;
		}
		const [, members] = await ensureProjectAccessData(queryClient, projectId);
		const role = members.find(
			(member) => member.userId === viewer.user?.id,
		)?.role;
		if (role === "admin") await data();
	},
});

function RouteComponent() {
	usePageTitle("Automation");
	const { id: workspaceId, projectId } = Route.useParams();
	const { canManage, isArchived } = useProjectAccess(projectId);

	if (!canManage) {
		return (
			<p className="text-sm text-muted-foreground">
				Only project admins can manage automation rules.
			</p>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			<div className="space-y-1">
				<h1 className="text-lg font-medium">Automation</h1>
				<p className="text-sm text-muted-foreground">
					Rules that change work items when something happens to them.
				</p>
			</div>
			{isArchived && <ArchivedBanner />}
			<Rules
				projectId={projectId}
				workspaceId={workspaceId}
				readOnly={isArchived}
			/>
		</div>
	);
}

function Rules({
	projectId,
	workspaceId,
	readOnly,
}: {
	projectId: string;
	workspaceId: string;
	readOnly: boolean;
}) {
	const { members, user } = useProjectAccess(projectId);
	const { data: states } = useSuspenseQuery(statesQueryOptions({ projectId }));
	const { data: labels } = useSuspenseQuery(labelsQueryOptions({ projectId }));
	const { data: cycles } = useSuspenseQuery(cyclesQueryOptions({ projectId }));
	const { data: modules } = useSuspenseQuery(
		modulesQueryOptions({ projectId }),
	);
	const context: RuleContext = { states, labels, members, cycles, modules };
	return (
		<Automation
			projectId={projectId}
			workspaceId={workspaceId}
			context={context}
			viewerId={user?.id}
			readOnly={readOnly}
		/>
	);
}
