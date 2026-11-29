import type { ProjectMember } from "@smelp/db";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import { ArchivedBanner } from "#/components/project/archived-banner";
import { AddMemberDialog } from "#/components/settings/members-project/add-member-dialog";
import {
	canManageMembers,
	createColumns,
} from "#/components/settings/members-project/columns";
import { DataTable } from "#/components/settings/members-project/data-table";
import type { Role } from "#/components/settings/role-select";
import { toast } from "#/components/ui/toast";
import { usePageTitle } from "#/hooks/use-page-title";
import { currentUserQueryOptions } from "#/lib/auth";
import { projectQueryOptions } from "#/lib/data/project";
import {
	projectMembersQueryOptions,
	removeProjectMember,
	updateProjectMemberRole,
} from "#/lib/data/project-members";
import { toastError } from "#/lib/errors";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/projects/$projectId/members",
)({
	component: RouteComponent,
	loader: async ({ context: { queryClient }, params: { projectId } }) => {
		await Promise.all([
			queryClient.ensureQueryData(projectMembersQueryOptions({ projectId })),
			queryClient.ensureQueryData(currentUserQueryOptions),
		]);
	},
});

function RouteComponent() {
	usePageTitle("Project members");
	const { projectId } = Route.useParams();
	const queryClient = useQueryClient();
	const router = useRouter();
	const { data: members } = useSuspenseQuery(
		projectMembersQueryOptions({ projectId }),
	);
	const { data: currentUser } = useSuspenseQuery(currentUserQueryOptions);
	const { data: project } = useSuspenseQuery(
		projectQueryOptions({ projectId }),
	);
	const isArchived = project.archivedAt !== null;

	const canManage = canManageMembers({
		isArchived,
		instanceRole: currentUser?.role,
		projectRole: members.find((m) => m.userId === currentUser?.id)?.role,
	});

	const columns = useMemo(() => {
		const handleRemove = async (member: ProjectMember) => {
			try {
				await removeProjectMember({ projectId, memberId: member.id });
				await queryClient.invalidateQueries({
					queryKey: ["project-members", projectId],
				});
				// A module's lead who was just removed no longer shows as the lead.
				await queryClient.invalidateQueries({
					queryKey: ["modules", projectId],
				});
				await queryClient.invalidateQueries({ queryKey: ["module"] });
				toast({
					type: "success",
					description: `Removed ${member.fullName} from the project.`,
				});
			} catch {
				toast({
					type: "error",
					description: "Failed to remove member.",
				});
			}
		};
		const handleRoleChange = async (member: ProjectMember, role: Role) => {
			try {
				await updateProjectMemberRole({ projectId, memberId: member.id, role });
			} catch (e) {
				toastError(e);
			}
			await queryClient.invalidateQueries({
				queryKey: ["project-members", projectId],
			});
			// Controls everywhere follow the viewer's own role, which may have changed.
			await router.invalidate();
		};
		return createColumns({
			canManage,
			onRemove: handleRemove,
			onRoleChange: handleRoleChange,
		});
	}, [canManage, projectId, queryClient, router]);

	return (
		<div className="flex flex-col gap-1">
			<div className="mb-4 flex items-center justify-between">
				<h1 className="text-lg font-medium">Members</h1>
				{canManage && <AddMemberDialog projectId={projectId} />}
			</div>
			{isArchived && <ArchivedBanner className="mb-4" />}
			<DataTable columns={columns} data={members} />
		</div>
	);
}
