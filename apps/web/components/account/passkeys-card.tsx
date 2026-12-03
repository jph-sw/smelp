import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as v from "valibot";
import { ConfirmButton } from "#/components/confirm-button";
import { FieldGroup } from "#/components/ui/field";
import { toast } from "#/components/ui/toast";
import { useAppForm } from "#/hooks/form";
import {
	addPasskey,
	passkeysQueryOptions,
	removePasskey,
	toastPasskeyError,
} from "#/lib/data/passkeys";
import { toastError } from "#/lib/errors";
import { formatDate, formatRelativeTime } from "#/lib/utils";
import { SettingsSection } from "./settings-section";

const PasskeySchema = v.object({
	name: v.pipe(
		v.string(),
		v.trim(),
		v.minLength(1, "Name the passkey, like the device or password manager."),
		v.maxLength(64, "Use at most 64 characters."),
	),
});

export function PasskeysCard() {
	const queryClient = useQueryClient();
	const { data: passkeys } = useQuery(passkeysQueryOptions);
	const supported = browserSupportsWebAuthn();

	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: passkeysQueryOptions.queryKey });

	const form = useAppForm({
		defaultValues: { name: "" },
		validators: { onSubmit: PasskeySchema },
		onSubmit: async ({ value, formApi }) => {
			try {
				const added = await addPasskey(v.parse(PasskeySchema, value).name);
				formApi.reset();
				toast({ type: "success", description: `Passkey ${added.name} added.` });
				await refresh();
			} catch (e) {
				toastPasskeyError(e);
			}
		},
	});

	const { mutate: remove, isPending: isRemoving } = useMutation({
		mutationFn: removePasskey,
		onSuccess: () =>
			toast({ type: "success", description: "Passkey deleted." }),
		onError: (e) => toastError(e),
		onSettled: refresh,
	});

	return (
		<SettingsSection
			title="Passkeys"
			description="Sign in with your fingerprint, face, screen lock or a security key instead of a password. A passkey also skips the two-factor code."
			className="space-y-4"
		>
			{supported ? (
				<form
					onSubmit={(e) => {
						e.preventDefault();
						form.handleSubmit();
					}}
				>
					<FieldGroup>
						<form.AppField
							name="name"
							children={(field) => (
								<field.TextField label="Passkey name" autoComplete="off" />
							)}
						/>
					</FieldGroup>
					<form.AppForm>
						<form.SubscribeButton label="Add passkey" />
					</form.AppForm>
				</form>
			) : (
				<p className="text-sm text-muted-foreground">
					This browser can't make passkeys.
				</p>
			)}

			{passkeys && passkeys.length > 0 && (
				<div className="flex flex-col gap-1">
					{passkeys.map((passkey) => (
						<div
							key={passkey.id}
							className="flex items-center gap-3 rounded-md py-2"
						>
							<div className="flex min-w-0 flex-col">
								<span className="text-sm font-medium [overflow-wrap:anywhere]">
									{passkey.name}
								</span>
								<span className="text-xs text-muted-foreground">
									Added {formatDate(passkey.createdAt)},{" "}
									{passkey.lastUsedAt === null
										? "never used"
										: `last used ${formatRelativeTime(passkey.lastUsedAt)}`}
								</span>
							</div>
							<div className="ml-auto">
								<ConfirmButton
									label={`Delete ${passkey.name}`}
									buttonLabel="Delete"
									title={`Delete ${passkey.name}?`}
									description="It won't sign you in any more. Remove it from the device or password manager too."
									confirmLabel="Delete passkey"
									disabled={isRemoving}
									onConfirm={() => remove({ id: passkey.id })}
								/>
							</div>
						</div>
					))}
				</div>
			)}
		</SettingsSection>
	);
}
