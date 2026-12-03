import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ConfirmButton } from "#/components/confirm-button";
import { toast } from "#/components/ui/toast";
import {
	revokeOtherSessions,
	revokeSession,
	sessionsQueryOptions,
} from "#/lib/data/sessions";
import { toastError } from "#/lib/errors";
import { describeUserAgent } from "#/lib/user-agent";
import { formatDate, formatRelativeTime } from "#/lib/utils";
import { SettingsSection } from "./settings-section";

export function SessionsCard() {
	const queryClient = useQueryClient();
	const { data: sessions } = useQuery(sessionsQueryOptions);

	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: sessionsQueryOptions.queryKey });

	const { mutate: revoke, isPending: isRevoking } = useMutation({
		mutationFn: revokeSession,
		onSuccess: () =>
			toast({ type: "success", description: "That browser is signed out." }),
		onError: (e) => toastError(e),
		onSettled: refresh,
	});

	const { mutate: revokeOthers, isPending: isRevokingOthers } = useMutation({
		mutationFn: revokeOtherSessions,
		onSuccess: ({ revoked }) =>
			toast({
				type: "success",
				description:
					revoked === 1
						? "Signed out 1 other browser."
						: `Signed out ${revoked} other browsers.`,
			}),
		onError: (e) => toastError(e),
		onSettled: refresh,
	});

	const others = sessions?.filter((session) => !session.current) ?? [];

	return (
		<SettingsSection
			title="Signed-in browsers"
			description="Where your account is signed in. Sign out a browser you don't recognize or a device you've lost."
			className="space-y-4"
		>
			{sessions && (
				<div className="flex flex-col gap-1">
					{sessions.map((session) => {
						const name = describeUserAgent(session.userAgent);
						return (
							<div
								key={session.id}
								className="flex items-center gap-3 rounded-md py-2"
							>
								<div className="flex min-w-0 flex-col">
									<span className="text-sm font-medium [overflow-wrap:anywhere]">
										{name}
										{session.current && " "}
										{session.current && (
											<span className="ml-2 text-xs font-normal text-muted-foreground">
												This browser
											</span>
										)}
									</span>
									<span className="text-xs text-muted-foreground">
										Signed in {formatDate(session.createdAt)}
										{!session.current &&
											`, last active ${formatRelativeTime(session.lastActiveAt)}`}
									</span>
								</div>
								{!session.current && (
									<div className="ml-auto">
										<ConfirmButton
											label={`Sign out ${name}`}
											buttonLabel="Sign out"
											title={`Sign out ${name}?`}
											description="Whoever uses that browser has to sign in again."
											confirmLabel="Sign out"
											disabled={isRevoking}
											onConfirm={() => revoke({ id: session.id })}
										/>
									</div>
								)}
							</div>
						);
					})}
				</div>
			)}

			{others.length > 0 && (
				<ConfirmButton
					buttonLabel="Sign out all others"
					title="Sign out all other browsers?"
					description="Every browser but this one has to sign in again. API tokens keep working."
					confirmLabel="Sign out all others"
					disabled={isRevokingOthers}
					onConfirm={() => revokeOthers()}
				/>
			)}
		</SettingsSection>
	);
}
