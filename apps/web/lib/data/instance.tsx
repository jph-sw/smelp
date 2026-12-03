import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

export const instanceStatusQueryOptions = queryOptions({
	queryKey: ["instance-status"],
	queryFn: () => orpc.instance.status(),
});

export const instanceVersionQueryOptions = queryOptions({
	queryKey: ["instance-version"],
	queryFn: () => orpc.instance.version(),
	staleTime: Number.POSITIVE_INFINITY,
});

export const instanceUsersQueryOptions = queryOptions({
	queryKey: ["instance-users"],
	queryFn: () => orpc.instance.users(),
});

export const publicWorkspacesQueryOptions = queryOptions({
	queryKey: ["public-workspaces"],
	queryFn: () => orpc.instance.publicWorkspaces(),
});

export const updateInstance = (input: {
	signupOpen?: boolean;
	publicAccess?: boolean;
}) => orpc.instance.update(input);

export const createPasswordReset = ({
	userId,
}: {
	userId: string;
	displayName: string;
}) => orpc.instance.createPasswordReset({ userId });

export const markEmailVerified = ({ userId }: { userId: string }) =>
	orpc.instance.markEmailVerified({ userId });

export const resetTwoFactor = ({ userId }: { userId: string }) =>
	orpc.instance.resetTwoFactor({ userId });

export const sendTestEmail = () => orpc.instance.sendTestEmail();

export const instanceBackupsQueryOptions = queryOptions({
	queryKey: ["instance-backups"],
	queryFn: () => orpc.instance.backups(),
});

export type BackupSchedule = Awaited<
	ReturnType<typeof orpc.instance.backups>
>["schedule"];

export type BackupFile = Awaited<
	ReturnType<typeof orpc.instance.backups>
>["files"][number];

export const updateInstanceBackups = (input: BackupSchedule) =>
	orpc.instance.updateBackups(input);

export const backUpInstanceNow = () => orpc.instance.backUpNow();

export const backupDownloadUrl = (name: string) =>
	`/api/instance/backups/${encodeURIComponent(name)}`;

export const backupAttachmentsUrl = (name: string) =>
	`${backupDownloadUrl(name)}/attachments`;
