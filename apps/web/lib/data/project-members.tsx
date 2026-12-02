import {
	type QueryClient,
	queryOptions,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { orpc } from "../orpc";
import { projectPermissions, useWorkspaceViewer } from "../workspace-viewer";
import { projectQueryOptions } from "./project";

export const projectMembersQueryOptions = ({
	projectId,
}: {
	projectId: string;
}) =>
	queryOptions({
		queryKey: ["project-members", projectId],
		queryFn: async () => {
			const members = await orpc.projectMembers.find({ projectId });
			return members;
		},
	});

export const availableProjectMembersQueryOptions = ({
	projectId,
}: {
	projectId: string;
}) =>
	queryOptions({
		queryKey: ["project-members", projectId, "available"],
		queryFn: async () => {
			const members = await orpc.projectMembers.findAvailable({ projectId });
			return members;
		},
	});

export const addProjectMember = ({
	projectId,
	userId,
	role,
}: {
	projectId: string;
	userId: string;
	role: "guest" | "member" | "admin";
}) => orpc.projectMembers.add({ projectId, userId, role });

export const removeProjectMember = ({
	projectId,
	memberId,
}: {
	projectId: string;
	memberId: string;
}) => orpc.projectMembers.remove({ projectId, memberId });

export const updateProjectMemberRole = ({
	projectId,
	memberId,
	role,
}: {
	projectId: string;
	memberId: string;
	role: "guest" | "member" | "admin";
}) => orpc.projectMembers.updateRole({ projectId, memberId, role });

// What useProjectAccess suspends on, for a route's loader to fetch alongside
// its own data, so the page doesn't suspend again once the loader is done.
export const ensureProjectAccessData = (
	queryClient: QueryClient,
	projectId: string,
) =>
	Promise.all([
		queryClient.ensureQueryData(projectQueryOptions({ projectId })),
		queryClient.ensureQueryData(projectMembersQueryOptions({ projectId })),
	]);

// What the person on the page can do in a project. The API enforces these rules
// too; this only decides which controls to show.
export function useProjectAccess(projectId: string) {
	const viewer = useWorkspaceViewer();
	const { data: members } = useSuspenseQuery(
		projectMembersQueryOptions({ projectId }),
	);
	const { data: project } = useSuspenseQuery(
		projectQueryOptions({ projectId }),
	);

	const role =
		viewer.mode === "public"
			? undefined
			: members.find((member) => member.userId === viewer.user.id)?.role;

	return {
		user: viewer.user,
		members,
		...projectPermissions(viewer, role, project),
	};
}
