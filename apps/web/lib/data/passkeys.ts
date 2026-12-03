import { ORPCError } from "@orpc/client";
import {
	startAuthentication,
	startRegistration,
	WebAuthnError,
} from "@simplewebauthn/browser";
import { queryOptions } from "@tanstack/react-query";
import { toast } from "#/components/ui/toast";
import { toastError } from "../errors";
import { orpc } from "../orpc";

export const passkeysQueryOptions = queryOptions({
	queryKey: ["passkeys"],
	queryFn: () => orpc.auth.passkeys.list(),
});

/** Asks the browser to make a passkey, then stores it under the given name. */
export async function addPasskey(name: string) {
	const { challengeId, options } = await orpc.auth.passkeys.startRegistration();
	const response = await startRegistration({ optionsJSON: options });
	return orpc.auth.passkeys.register({ challengeId, name, response });
}

export const removePasskey = ({ id }: { id: string }) =>
	orpc.auth.passkeys.remove({ id });

/** Lets the person pick a passkey for this site and signs in with it. */
export async function signInWithPasskey() {
	const { challengeId, options } = await orpc.auth.passkeys.startSignIn();
	const response = await startAuthentication({ optionsJSON: options });
	return (await orpc.auth.passkeys.signIn({ challengeId, response })).user;
}

// The browser's own errors say little a person can act on, and cancelling the
// prompt isn't an error at all.
export function toastPasskeyError(error: unknown) {
	if (error instanceof ORPCError) return toastError(error);
	const name =
		error instanceof WebAuthnError
			? (error.cause as Error | undefined)?.name
			: (error as Error | undefined)?.name;
	if (name === "NotAllowedError" || name === "AbortError") return;
	if (
		error instanceof WebAuthnError &&
		error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED"
	) {
		toast({
			type: "error",
			description: "This device already has a passkey for your account.",
		});
		return;
	}
	toastError(error, "Your browser couldn't use a passkey. Please try again.");
}
