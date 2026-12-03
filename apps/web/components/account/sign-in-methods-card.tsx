import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import { toast } from "#/components/ui/toast";
import {
	linkedAccountsQueryOptions,
	startOidcLink,
	unlinkOidc,
} from "#/lib/data/sign-in-options";
import { toastError } from "#/lib/errors";
import { SettingsSection } from "./settings-section";

export function SignInMethodsCard({
	accounts,
}: {
	accounts: {
		hasPassword: boolean;
		providers: { id: string; label: string }[];
		linkable: { id: string; name: string }[];
	};
}) {
	const queryClient = useQueryClient();
	const [isUnlinking, setIsUnlinking] = useState(false);
	const [isLinking, setIsLinking] = useState(false);
	// Unlinking one provider is safe while a password or another provider remains.
	const canUnlink = accounts.hasPassword || accounts.providers.length > 1;

	const link = async (provider: string) => {
		setIsLinking(true);
		try {
			const { url } = await startOidcLink(provider);
			// Leaves for the provider, which sends the browser back here.
			window.location.assign(url);
		} catch (e) {
			toastError(e);
			setIsLinking(false);
		}
	};

	const unlink = async (id: string) => {
		setIsUnlinking(true);
		try {
			await unlinkOidc(id);
			await queryClient.invalidateQueries({
				queryKey: linkedAccountsQueryOptions.queryKey,
			});
			toast({ type: "success", description: "Provider unlinked." });
		} catch (e) {
			toastError(e);
		} finally {
			setIsUnlinking(false);
		}
	};

	return (
		<SettingsSection title="Single sign-on" className="space-y-2">
			{accounts.providers.map((provider) => (
				<div
					key={provider.id}
					className="flex items-center justify-between gap-4"
				>
					<span className="text-sm [overflow-wrap:anywhere]">
						Linked to {provider.label}
					</span>
					{canUnlink && (
						<Button
							type="button"
							variant="outline"
							disabled={isUnlinking}
							onClick={() => unlink(provider.id)}
						>
							Unlink
						</Button>
					)}
				</div>
			))}
			{accounts.linkable.map((provider) => (
				<Button
					key={provider.id}
					type="button"
					variant="outline"
					disabled={isLinking}
					onClick={() => link(provider.id)}
				>
					Link {provider.name}
				</Button>
			))}
			{!canUnlink && accounts.providers.length > 0 && (
				<p className="text-xs text-muted-foreground">
					This is the only way you can sign in, because your account has no
					password, so it can't be unlinked.
				</p>
			)}
		</SettingsSection>
	);
}
