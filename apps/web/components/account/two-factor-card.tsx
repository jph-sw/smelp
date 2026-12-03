import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { renderSVG } from "uqr";
import * as v from "valibot";
import { copyToClipboard } from "#/components/copy-link";
import { Button } from "#/components/ui/button";
import { FieldGroup } from "#/components/ui/field";
import { toast } from "#/components/ui/toast";
import { useAppForm } from "#/hooks/form";
import {
	disableTwoFactor,
	enableTwoFactor,
	regenerateRecoveryCodes,
	startTwoFactorSetup,
	twoFactorQueryOptions,
} from "#/lib/data/two-factor";
import { toastError } from "#/lib/errors";
import { SettingsSection } from "./settings-section";

const Password = v.pipe(v.string(), v.minLength(1, "Enter your password."));
const Code = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, "Enter a code from your authenticator app."),
);

type Step =
	| { kind: "idle" }
	| { kind: "setup"; secret: string; uri: string }
	| { kind: "codes"; codes: string[] }
	| { kind: "disable" }
	| { kind: "regenerate" };

export function TwoFactorCard() {
	const queryClient = useQueryClient();
	const { data: status } = useQuery(twoFactorQueryOptions);
	const [step, setStep] = useState<Step>({ kind: "idle" });

	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: twoFactorQueryOptions.queryKey });

	const showCodes = async (codes: string[]) => {
		setStep({ kind: "codes", codes });
		await refresh();
	};

	return (
		<SettingsSection
			title="Two-factor authentication"
			description="Signing in with your password also asks for a code from an authenticator app, so a leaked password isn't enough."
			className="space-y-4"
		>
			{step.kind === "codes" ? (
				<RecoveryCodes
					codes={step.codes}
					onDone={() => setStep({ kind: "idle" })}
				/>
			) : step.kind === "setup" ? (
				<ConfirmSetup
					secret={step.secret}
					uri={step.uri}
					onEnabled={showCodes}
					onCancel={() => setStep({ kind: "idle" })}
				/>
			) : status?.enabled ? (
				<>
					<p className="text-sm">
						On.{" "}
						<span className="text-muted-foreground">
							{status.recoveryCodesLeft === 1
								? "1 recovery code left."
								: `${status.recoveryCodesLeft} recovery codes left.`}
						</span>
					</p>
					{step.kind === "disable" ? (
						<DisableForm
							onDisabled={async () => {
								setStep({ kind: "idle" });
								await refresh();
								toast({
									type: "success",
									description: "Two-factor authentication is off.",
								});
							}}
							onCancel={() => setStep({ kind: "idle" })}
						/>
					) : step.kind === "regenerate" ? (
						<RegenerateForm
							onRegenerated={showCodes}
							onCancel={() => setStep({ kind: "idle" })}
						/>
					) : (
						<div className="flex flex-wrap gap-2">
							<Button
								variant="outline"
								onClick={() => setStep({ kind: "regenerate" })}
							>
								New recovery codes
							</Button>
							<Button
								variant="outline"
								onClick={() => setStep({ kind: "disable" })}
							>
								Turn off
							</Button>
						</div>
					)}
				</>
			) : (
				status && (
					<StartSetupForm
						onStarted={(secret, uri) => setStep({ kind: "setup", secret, uri })}
					/>
				)
			)}
		</SettingsSection>
	);
}

function StartSetupForm({
	onStarted,
}: {
	onStarted: (secret: string, uri: string) => void;
}) {
	const form = useAppForm({
		defaultValues: { password: "" },
		validators: { onSubmit: v.object({ password: Password }) },
		onSubmit: async ({ value }) => {
			try {
				const { secret, uri } = await startTwoFactorSetup(value.password);
				onStarted(secret, uri);
			} catch (e) {
				toastError(e);
			}
		},
	});

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				form.handleSubmit();
			}}
		>
			<FieldGroup>
				<form.AppField
					name="password"
					children={(field) => (
						<field.TextField
							label="Current password"
							type="password"
							autoComplete="current-password"
						/>
					)}
				/>
			</FieldGroup>
			<form.AppForm>
				<form.SubscribeButton label="Set up two-factor" />
			</form.AppForm>
		</form>
	);
}

function ConfirmSetup({
	secret,
	uri,
	onEnabled,
	onCancel,
}: {
	secret: string;
	uri: string;
	onEnabled: (codes: string[]) => void;
	onCancel: () => void;
}) {
	const qr = `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(uri, { border: 2 }))}`;
	const form = useAppForm({
		defaultValues: { code: "" },
		validators: { onSubmit: v.object({ code: Code }) },
		onSubmit: async ({ value }) => {
			try {
				const { recoveryCodes } = await enableTwoFactor(value.code);
				onEnabled(recoveryCodes);
			} catch (e) {
				toastError(e);
			}
		},
	});

	return (
		<div className="space-y-4">
			<p className="text-sm">
				Scan this with your authenticator app, then enter the code it shows.
			</p>
			<img
				src={qr}
				alt="QR code to add smelp to your authenticator app"
				className="size-44 rounded-md bg-white"
			/>
			<p className="text-sm text-muted-foreground">
				Can't scan it? Enter this key instead:{" "}
				<code className="font-mono text-foreground [overflow-wrap:anywhere]">
					{secret.match(/.{1,4}/g)?.join(" ")}
				</code>
			</p>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					form.handleSubmit();
				}}
			>
				<FieldGroup>
					<form.AppField
						name="code"
						children={(field) => (
							<field.TextField label="Code" autoComplete="one-time-code" />
						)}
					/>
				</FieldGroup>
				<div className="flex gap-2">
					<form.AppForm>
						<form.SubscribeButton label="Turn on" />
					</form.AppForm>
					<Button
						type="button"
						variant="ghost"
						className="mt-4"
						onClick={onCancel}
					>
						Cancel
					</Button>
				</div>
			</form>
		</div>
	);
}

function RecoveryCodes({
	codes,
	onDone,
}: {
	codes: string[];
	onDone: () => void;
}) {
	return (
		<div className="space-y-3 rounded-lg bg-secondary p-3">
			<p className="text-sm font-medium">Save your recovery codes</p>
			<p className="text-xs text-muted-foreground">
				Each one signs you in once if you lose your authenticator. They won't be
				shown again, so keep them somewhere safe now.
			</p>
			<ul
				aria-label="Recovery codes"
				className="grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-sm"
			>
				{codes.map((code) => (
					<li key={code}>{code}</li>
				))}
			</ul>
			<div className="flex gap-2">
				<Button
					variant="outline"
					onClick={() =>
						copyToClipboard(codes.join("\n"), "Recovery codes copied.")
					}
				>
					Copy codes
				</Button>
				<Button onClick={onDone}>Done</Button>
			</div>
		</div>
	);
}

function DisableForm({
	onDisabled,
	onCancel,
}: {
	onDisabled: () => void;
	onCancel: () => void;
}) {
	const form = useAppForm({
		defaultValues: { password: "", code: "" },
		validators: { onSubmit: v.object({ password: Password, code: Code }) },
		onSubmit: async ({ value }) => {
			try {
				await disableTwoFactor(value);
				onDisabled();
			} catch (e) {
				toastError(e);
			}
		},
	});

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				form.handleSubmit();
			}}
		>
			<FieldGroup>
				<form.AppField
					name="password"
					children={(field) => (
						<field.TextField
							label="Current password"
							type="password"
							autoComplete="current-password"
						/>
					)}
				/>
				<form.AppField
					name="code"
					children={(field) => (
						<field.TextField
							label="Code or recovery code"
							autoComplete="one-time-code"
						/>
					)}
				/>
			</FieldGroup>
			<div className="flex gap-2">
				<form.AppForm>
					<form.SubscribeButton label="Turn off two-factor" />
				</form.AppForm>
				<Button
					type="button"
					variant="ghost"
					className="mt-4"
					onClick={onCancel}
				>
					Cancel
				</Button>
			</div>
		</form>
	);
}

function RegenerateForm({
	onRegenerated,
	onCancel,
}: {
	onRegenerated: (codes: string[]) => void;
	onCancel: () => void;
}) {
	const form = useAppForm({
		defaultValues: { code: "" },
		validators: { onSubmit: v.object({ code: Code }) },
		onSubmit: async ({ value }) => {
			try {
				const { recoveryCodes } = await regenerateRecoveryCodes(value.code);
				onRegenerated(recoveryCodes);
			} catch (e) {
				toastError(e);
			}
		},
	});

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				form.handleSubmit();
			}}
		>
			<FieldGroup>
				<form.AppField
					name="code"
					children={(field) => (
						<field.TextField
							label="Code or recovery code"
							autoComplete="one-time-code"
						/>
					)}
				/>
			</FieldGroup>
			<p className="text-xs text-muted-foreground">
				Your old recovery codes stop working.
			</p>
			<div className="flex gap-2">
				<form.AppForm>
					<form.SubscribeButton label="Make new codes" />
				</form.AppForm>
				<Button
					type="button"
					variant="ghost"
					className="mt-4"
					onClick={onCancel}
				>
					Cancel
				</Button>
			</div>
		</form>
	);
}
