import { Delete02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProjectMember } from "@smelp/db";
import { createColumnHelper } from "@tanstack/react-table";
import { type Role, RoleSelect } from "#/components/settings/role-select";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "#/components/ui/alert-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "#/components/ui/avatar";
import { Button } from "#/components/ui/button";
import { formatDate, initials } from "#/lib/utils";
import type { DataTableFeatures } from "./data-table-features";

const columnHelper = createColumnHelper<DataTableFeatures, ProjectMember>();

function RemoveMemberCell({
	member,
	onRemove,
}: {
	member: ProjectMember;
	onRemove: (member: ProjectMember) => Promise<void>;
}) {
	return (
		<AlertDialog pendingAnnouncement={`Removing ${member.fullName}`}>
			<AlertDialogTrigger
				render={<Button variant="ghost" size="icon" />}
				aria-label="Remove member"
			>
				<HugeiconsIcon icon={Delete02Icon} />
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove {member.fullName}?</AlertDialogTitle>
					<AlertDialogDescription>
						This will remove {member.fullName} from the project. They will lose
						access immediately. This action cannot be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						action={() => onRemove(member)}
					>
						Remove member
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

// Members of an archived project can't be added, removed or given another role
// until it is unarchived.
export function canManageMembers({
	isArchived,
	instanceRole,
	projectRole,
}: {
	isArchived: boolean;
	instanceRole: string | null | undefined;
	projectRole: ProjectMember["role"] | undefined;
}) {
	return !isArchived && (instanceRole === "admin" || projectRole === "admin");
}

export function createColumns({
	canManage,
	onRemove,
	onRoleChange,
}: {
	canManage: boolean;
	onRemove: (member: ProjectMember) => Promise<void>;
	onRoleChange: (member: ProjectMember, role: Role) => void;
}) {
	return columnHelper.columns([
		columnHelper.accessor("fullName", {
			header: "Full name",
			cell: ({ row }) => {
				const displayName: string = row.getValue("displayName");
				const fullName: string = row.getValue("fullName");
				const image: string = row.getValue("image");
				return (
					<div className="flex items-center gap-3">
						<Avatar size="sm">
							<AvatarImage src={image ?? undefined} />
							<AvatarFallback>{initials(displayName)}</AvatarFallback>
						</Avatar>
						<span>{fullName}</span>
					</div>
				);
			},
		}),
		columnHelper.accessor("displayName", {
			header: "Display name",
		}),
		columnHelper.accessor("email", {
			header: "Email",
		}),
		columnHelper.accessor("role", {
			header: "Role",
			cell: ({ row }) => {
				const member = row.original;
				return canManage ? (
					<RoleSelect
						label={`Role for ${member.displayName}`}
						value={member.role}
						onChange={(role) => onRoleChange(member, role)}
					/>
				) : (
					<span className="capitalize">{member.role}</span>
				);
			},
		}),
		columnHelper.accessor("createdAt", {
			header: "Joining date",
			cell: ({ row }) => {
				return formatDate(row.getValue("createdAt"));
			},
		}),
		...(canManage
			? [
					columnHelper.display({
						id: "actions",
						header: "",
						cell: ({ row }) => (
							<div className="flex justify-end">
								<RemoveMemberCell member={row.original} onRemove={onRemove} />
							</div>
						),
					}),
				]
			: []),
	]);
}
