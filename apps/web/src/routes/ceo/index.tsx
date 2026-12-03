import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { ConfirmButton } from "#/components/confirm-button";
import { CopyLink } from "#/components/copy-link";
import { BackupsCard } from "#/components/instance/backups-card";
import { Avatar, AvatarFallback, AvatarImage } from "#/components/ui/avatar";
import { Button } from "#/components/ui/button";
import { Card, CardContent } from "#/components/ui/card";
import { Field, FieldLabel } from "#/components/ui/field";
import { Switch } from "#/components/ui/switch";
import { toast } from "#/components/ui/toast";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	createPasswordReset,
	instanceBackupsQueryOptions,
	instanceStatusQueryOptions,
	instanceUsersQueryOptions,
	instanceVersionQueryOptions,
	markEmailVerified,
	resetTwoFactor,
	sendTestEmail,
	updateInstance,
} from "#/lib/data/instance";
import { toastError } from "#/lib/errors";
import { formatDate, initials } from "#/lib/utils";

export const Route = createFileRoute("/ceo/")({
	component: RouteComponent,
	loader: ({ context: { queryClient } }) =>
		Promise.all([
			queryClient.ensureQueryData(instanceStatusQueryOptions),
			queryClient.ensureQueryData(instanceUsersQueryOptions),
			queryClient.ensureQueryData(instanceVersionQueryOptions),
			queryClient.ensureQueryData(instanceBackupsQueryOptions),
		]),
});

function RouteComponent() {
	usePageTitle("Instance admin");
	const queryClient = useQueryClient();
	const [resetLink, setResetLink] = useState<{
		displayName: string;
		link: string;
		emailed: boolean;
	} | null>(null);
	const { data: status } = useSuspenseQuery(instanceStatusQueryOptions);
	const { data: users } = useSuspenseQuery(instanceUsersQueryOptions);
	const { data: instance } = useSuspenseQuery(instanceVersionQueryOptions);

	const { mutate: update, isPending } = useMutation({
		mutationFn: updateInstance,
		onError: (e) => toastError(e),
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({
					queryKey: instanceStatusQueryOptions.queryKey,
				}),
				queryClient.invalidateQueries({ queryKey: ["projects"] }),
			]),
	});

	const { mutate: verifyByHand, isPending: isVerifying } = useMutation({
		mutationFn: markEmailVerified,
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: instanceUsersQueryOptions.queryKey,
			}),
		onError: (e) => toastError(e),
	});

	const { mutate: resetUserTwoFactor, isPending: isResettingTwoFactor } =
		useMutation({
			mutationFn: resetTwoFactor,
			onSuccess: () => {
				toast({ type: "success", description: "Two-factor turned off." });
				return queryClient.invalidateQueries({
					queryKey: instanceUsersQueryOptions.queryKey,
				});
			},
			onError: (e) => toastError(e),
		});

	const { mutate: sendTest, isPending: isSendingTest } = useMutation({
		mutationFn: sendTestEmail,
		onSuccess: ({ to }) =>
			toast({ type: "success", description: `Test email sent to ${to}.` }),
		onError: (e) => toastError(e),
	});

	const { mutate: createReset, isPending: isCreatingReset } = useMutation({
		mutationFn: createPasswordReset,
		onSuccess: ({ token, emailDelivery }, { displayName }) => {
			setResetLink({
				displayName,
				link: `${window.location.origin}/reset-password/${token}`,
				emailed: emailDelivery === "sent",
			});
			if (emailDelivery === "failed") {
				toast({
					type: "error",
					description:
						"The reset email couldn't be sent. Copy the link instead.",
				});
			}
		},
		onError: (e) => toastError(e),
	});

	return (
		<div className="space-y-8">
			<div className="flex items-baseline justify-between gap-4">
				<div>
					<h1 className="text-xl font-medium">Instance settings</h1>
					<p className="text-xs text-muted-foreground">
						smelp {instance.version}
					</p>
				</div>
				<Link to="/" className="underline underline-offset-3">
					Back to smelp
				</Link>
			</div>
			<Card>
				<CardContent>
					<Field className="flex-row items-center justify-between gap-4">
						<div>
							<h2 className="text-sm font-semibold">
								<FieldLabel>Public sign-up</FieldLabel>
							</h2>
							<p className="text-card-foreground/70">
								When this is off, people can only join with an invite link from
								a workspace admin.
							</p>
						</div>
						<Switch
							checked={status.signupOpen}
							disabled={isPending}
							onCheckedChange={(signupOpen) => update({ signupOpen })}
						/>
					</Field>
				</CardContent>
			</Card>
			<Card>
				<CardContent>
					<Field className="flex-row items-center justify-between gap-4">
						<div>
							<h2 className="text-sm font-semibold">
								<FieldLabel>Public instance</FieldLabel>
							</h2>
							<p className="text-card-foreground/70">
								Visitors can read the public projects of workspaces marked
								public, without an account. They can't change anything.
							</p>
						</div>
						<Switch
							checked={status.publicAccess}
							disabled={isPending}
							onCheckedChange={(publicAccess) => update({ publicAccess })}
						/>
					</Field>
				</CardContent>
			</Card>
			<Card>
				<CardContent className="flex flex-wrap items-center justify-between gap-4">
					<div className="min-w-0 flex-1 basis-64">
						<h2 className="text-sm font-semibold">
							Email is {status.emailEnabled ? "on" : "off"}
						</h2>
						<p className="text-card-foreground/70">
							{status.emailEnabled
								? "Invites and password reset links are emailed, and people can reset a forgotten password themselves."
								: "Invite and password reset links are shown here to copy and send yourself. To turn email on, set SMTP_HOST, SMTP_FROM and APP_URL on the server."}
						</p>
					</div>
					{status.emailEnabled && (
						<Button
							variant="outline"
							disabled={isSendingTest}
							onClick={() => sendTest()}
						>
							Send test email
						</Button>
					)}
				</CardContent>
			</Card>
			<BackupsCard />
			{resetLink && (
				<CopyLink
					title={
						resetLink.emailed
							? `Reset link emailed to ${resetLink.displayName}. You can also copy it`
							: `Send this password reset link to ${resetLink.displayName}`
					}
					hint={
						resetLink.emailed
							? "It works once and expires in 24 hours."
							: "It works once and expires in 24 hours. It won't be shown again, so copy it now."
					}
					link={resetLink.link}
				/>
			)}
			<section className="flex flex-col gap-1" aria-labelledby="users-label">
				<h2
					id="users-label"
					className="text-xs font-medium text-muted-foreground"
				>
					Users
				</h2>
				{users.map((user) => (
					<div key={user.id} className="flex items-center gap-3 px-2 py-2">
						<Avatar size="sm">
							<AvatarImage src={user.image ?? undefined} alt="" />
							<AvatarFallback>{initials(user.displayName)}</AvatarFallback>
						</Avatar>
						<div className="flex min-w-0 flex-col">
							<span className="text-sm font-medium [overflow-wrap:anywhere]">
								{user.displayName}
							</span>
							<span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
								{user.email}
							</span>
						</div>
						<span
							className="ml-auto shrink-0 text-xs text-muted-foreground"
							title={`Joined ${formatDate(user.createdAt)}`}
						>
							{user.role === "admin" ? "Instance admin" : "User"}
						</span>
						{user.emailVerified !== 1 && (
							<>
								<span className="shrink-0 text-xs text-muted-foreground">
									Email not verified
								</span>
								<Button
									variant="ghost"
									size="sm"
									className="shrink-0"
									disabled={isVerifying}
									aria-label={`Mark verified for ${user.displayName}`}
									onClick={() => verifyByHand({ userId: user.id })}
								>
									Mark verified
								</Button>
							</>
						)}
						{user.twoFactorEnabled === 1 && (
							<ConfirmButton
								label={`Reset two-factor for ${user.displayName}`}
								buttonLabel="Reset two-factor"
								title={`Reset two-factor for ${user.displayName}?`}
								description="Their authenticator app and recovery codes stop working, and their password alone signs them in until they turn two-factor on again. Do this only once you're sure it's them asking."
								confirmLabel="Reset two-factor"
								disabled={isResettingTwoFactor}
								onConfirm={() => resetUserTwoFactor({ userId: user.id })}
							/>
						)}
						<Button
							variant="ghost"
							size="sm"
							className="shrink-0"
							disabled={isCreatingReset}
							aria-label={`Reset password for ${user.displayName}`}
							onClick={() =>
								createReset({
									userId: user.id,
									displayName: user.displayName,
								})
							}
						>
							Reset password
						</Button>
					</div>
				))}
			</section>
		</div>
	);
}
