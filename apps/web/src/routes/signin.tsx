import { ORPCError } from "@orpc/client";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { useState } from "react";
import * as v from "valibot";
import { InsecureCookieWarning } from "#/components/insecure-cookie-warning";
import { OidcButtons } from "#/components/oidc-button";
import { Button } from "#/components/ui/button";
import {
	Card,
	CardContent,
	CardFooter,
	CardHeader,
} from "#/components/ui/card";
import { FieldGroup } from "#/components/ui/field";
import { useAppForm } from "#/hooks/form";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	instanceStatusQueryOptions,
	publicWorkspacesQueryOptions,
} from "#/lib/data/instance";
import { signInWithPasskey, toastPasskeyError } from "#/lib/data/passkeys";
import {
	OIDC_ERROR_MESSAGES,
	signInOptionsQueryOptions,
} from "#/lib/data/sign-in-options";
import { toastError } from "#/lib/errors";
import { signIn, startSession, verifySignInCode } from "../../lib/auth";

const SignInSchema = v.object({
	email: v.pipe(v.string(), v.email("Enter a valid email address.")),
	password: v.pipe(v.string(), v.minLength(1, "Enter your password.")),
});

const CodeSchema = v.object({
	code: v.pipe(
		v.string(),
		v.trim(),
		v.minLength(1, "Enter the code from your authenticator app."),
	),
});

// Only a path on this site, so a crafted link can't send someone elsewhere after
// they sign in.
function localPath(value: unknown) {
	return typeof value === "string" && /^\/(?![/\\])/.test(value)
		? value
		: undefined;
}

export const Route = createFileRoute("/signin")({
	validateSearch: (
		search: Record<string, unknown>,
	): { invite?: string; oidcError?: string; redirect?: string } => ({
		invite: typeof search.invite === "string" ? search.invite : undefined,
		oidcError:
			typeof search.oidcError === "string" ? search.oidcError : undefined,
		redirect: localPath(search.redirect),
	}),
	beforeLoad: ({ context, search }) => {
		if (context.user != null) {
			throw search.invite
				? redirect({ to: "/invite/$token", params: { token: search.invite } })
				: redirect({ href: search.redirect ?? "/" });
		}
	},
	loader: async ({ context: { queryClient } }) => {
		const [status] = await Promise.all([
			queryClient.ensureQueryData(instanceStatusQueryOptions),
			queryClient.ensureQueryData(signInOptionsQueryOptions),
			queryClient.ensureQueryData(publicWorkspacesQueryOptions),
		]);
		if (status.needsSetup) throw redirect({ to: "/signup" });
	},
	component: SignIn,
});

function SignIn() {
	usePageTitle("Sign in");
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const { invite, oidcError, redirect: returnTo } = Route.useSearch();
	const { data: status } = useSuspenseQuery(instanceStatusQueryOptions);
	const { data: publicWorkspaces } = useSuspenseQuery(
		publicWorkspacesQueryOptions,
	);
	const canBrowse = publicWorkspaces.length > 0;
	// Set once the password was right and a two-factor code is still owed.
	const [challenge, setChallenge] = useState<string | null>(null);
	const [passkeyPending, setPasskeyPending] = useState(false);

	const enter = async () => {
		await startSession(queryClient);
		if (invite) {
			navigate({ to: "/invite/$token", params: { token: invite } });
		} else {
			navigate({ href: returnTo ?? "/" });
		}
	};

	// A passkey is both factors, so it never stops at the two-factor step.
	const passkeySignIn = async () => {
		setPasskeyPending(true);
		try {
			await signInWithPasskey();
			await enter();
		} catch (error) {
			toastPasskeyError(error);
		} finally {
			setPasskeyPending(false);
		}
	};

	const form = useAppForm({
		defaultValues: {
			email: "",
			password: "",
		},
		validators: {
			onSubmit: SignInSchema,
		},
		onSubmit: async ({ value }) => {
			try {
				const owed = await signIn(value.email, value.password);
				if (owed) {
					setChallenge(owed);
					return;
				}
				await enter();
			} catch (error) {
				toastError(error);
			}
		},
	});

	if (challenge) {
		return (
			<TwoFactorStep
				challenge={challenge}
				onSignedIn={enter}
				onRestart={() => setChallenge(null)}
			/>
		);
	}

	return (
		<main className="flex min-h-dvh w-full items-center justify-center p-4">
			<Card className="w-full max-w-sm">
				<CardHeader>
					<h1 className="font-medium">Sign in</h1>
				</CardHeader>
				<CardContent className="space-y-4">
					<InsecureCookieWarning />
					{oidcError && (
						<p role="alert" className="text-sm text-destructive">
							{Object.hasOwn(OIDC_ERROR_MESSAGES, oidcError)
								? OIDC_ERROR_MESSAGES[oidcError]
								: OIDC_ERROR_MESSAGES.failed}
						</p>
					)}
					<form
						onSubmit={(e) => {
							e.preventDefault();
							form.handleSubmit();
						}}
					>
						<FieldGroup>
							<form.AppField
								name="email"
								children={(field) => (
									<field.TextField
										label="Email"
										type="email"
										autoComplete="email"
									/>
								)}
							/>
							<form.AppField
								name="password"
								children={(field) => (
									<field.TextField
										label="Password"
										type="password"
										autoComplete="current-password"
									/>
								)}
							/>
						</FieldGroup>
						<form.AppForm>
							<form.SubscribeButton label="Sign in" className="w-full" />
						</form.AppForm>
					</form>
					{browserSupportsWebAuthn() && (
						<Button
							variant="outline"
							className="w-full"
							disabled={passkeyPending}
							onClick={passkeySignIn}
						>
							Sign in with a passkey
						</Button>
					)}
					<OidcButtons invite={invite} next={returnTo} />
				</CardContent>
				{(status.signupOpen || invite || status.emailEnabled || canBrowse) && (
					<CardFooter className="flex-col items-start gap-2">
						{status.emailEnabled && (
							<Link
								to="/forgot-password"
								className="underline underline-offset-3"
							>
								Forgot your password?
							</Link>
						)}
						{(status.signupOpen || invite) && (
							<p>
								No account?{" "}
								<Link
									to="/signup"
									search={{ invite }}
									className="underline underline-offset-3"
								>
									Sign up
								</Link>
							</p>
						)}
						{canBrowse && (
							<Link to="/" className="underline underline-offset-3">
								Browse public workspaces
							</Link>
						)}
					</CardFooter>
				)}
			</Card>
		</main>
	);
}

function TwoFactorStep({
	challenge,
	onSignedIn,
	onRestart,
}: {
	challenge: string;
	onSignedIn: () => Promise<void>;
	onRestart: () => void;
}) {
	const form = useAppForm({
		defaultValues: { code: "" },
		validators: { onSubmit: CodeSchema },
		onSubmit: async ({ value }) => {
			try {
				await verifySignInCode(challenge, value.code);
				await onSignedIn();
			} catch (error) {
				// An expired or used-up challenge needs the password again.
				if (error instanceof ORPCError && error.code === "UNAUTHORIZED") {
					onRestart();
				}
				toastError(error);
			}
		},
	});

	return (
		<main className="flex min-h-dvh w-full items-center justify-center p-4">
			<Card className="w-full max-w-sm">
				<CardHeader className="space-y-1">
					<h1 className="font-medium">Two-factor authentication</h1>
					<p className="text-sm text-muted-foreground">
						Enter the 6-digit code from your authenticator app, or one of your
						recovery codes.
					</p>
				</CardHeader>
				<CardContent>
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
						<form.AppForm>
							<form.SubscribeButton label="Verify" className="w-full" />
						</form.AppForm>
					</form>
				</CardContent>
				<CardFooter>
					<Button variant="link" className="px-0" onClick={onRestart}>
						Back to sign in
					</Button>
				</CardFooter>
			</Card>
		</main>
	);
}
