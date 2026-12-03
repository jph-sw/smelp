import {
	type AuthenticationResponseJSON,
	type AuthenticatorTransportFuture,
	generateAuthenticationOptions,
	generateRegistrationOptions,
	type RegistrationResponseJSON,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
} from "@simplewebauthn/server";

export type { AuthenticationResponseJSON, RegistrationResponseJSON };

const TRANSPORTS: readonly string[] = [
	"ble",
	"cable",
	"hybrid",
	"internal",
	"nfc",
	"smart-card",
	"usb",
] satisfies AuthenticatorTransportFuture[];

/** Transports a browser reported, minus any this library doesn't know. */
export const knownTransports = (list: string[]) =>
	list.filter((t): t is AuthenticatorTransportFuture => TRANSPORTS.includes(t));

/** Who passkeys belong to: this install's host name, and the origins allowed to use them. */
export type RelyingParty = { id: string; origins: string[] };

/**
 * The relying party ID is the host name of the instance's public address.
 * The browser's own origin also counts when it has that exact host name, so a
 * dev server on another port, or an HTTPS proxy without TRUST_PROXY, still
 * works. A subdomain never matches, so it can't use these passkeys.
 */
export function relyingParty(
	appUrl: string,
	requestOrigin: string | null,
): RelyingParty {
	const app = new URL(appUrl);
	const origins = [app.origin];
	if (requestOrigin) {
		try {
			const origin = new URL(requestOrigin);
			if (origin.hostname === app.hostname && origin.origin !== app.origin) {
				origins.push(origin.origin);
			}
		} catch {}
	}
	return { id: app.hostname, origins };
}

export type StoredPasskey = {
	id: string;
	publicKey: Uint8Array;
	counter: number;
	transports: AuthenticatorTransportFuture[] | null;
};

const TIMEOUT_MS = 5 * 60 * 1000;

const userHandle = (userId: string) => new TextEncoder().encode(userId);

export function passkeyRegistrationOptions(
	rp: RelyingParty,
	user: { id: string; email: string; displayName: string },
	existing: Pick<StoredPasskey, "id" | "transports">[],
) {
	return generateRegistrationOptions({
		rpName: "smelp",
		rpID: rp.id,
		userID: userHandle(user.id),
		userName: user.email,
		userDisplayName: user.displayName,
		timeout: TIMEOUT_MS,
		attestationType: "none",
		excludeCredentials: existing.map((passkey) => ({
			id: passkey.id,
			transports: passkey.transports ?? undefined,
		})),
		// Discoverable, so sign-in needs no email; verified (PIN or biometrics),
		// so a passkey counts as two factors on its own.
		authenticatorSelection: {
			residentKey: "required",
			userVerification: "required",
		},
	});
}

/** The credential to store, or null if the browser's answer doesn't check out. */
export async function verifyPasskeyRegistration(
	rp: RelyingParty,
	response: RegistrationResponseJSON,
	expectedChallenge: string,
): Promise<StoredPasskey | null> {
	try {
		const { verified, registrationInfo } = await verifyRegistrationResponse({
			response,
			expectedChallenge,
			expectedOrigin: rp.origins,
			expectedRPID: rp.id,
			requireUserVerification: true,
		});
		if (!verified) return null;
		const { credential } = registrationInfo;
		return {
			id: credential.id,
			publicKey: credential.publicKey,
			counter: credential.counter,
			transports: credential.transports ?? null,
		};
	} catch {
		return null;
	}
}

// No allowCredentials: the browser offers whichever passkey the person has here.
export function passkeySignInOptions(rp: RelyingParty) {
	return generateAuthenticationOptions({
		rpID: rp.id,
		timeout: TIMEOUT_MS,
		userVerification: "required",
	});
}

/** The new signature counter, or null if the assertion doesn't check out. */
export async function verifyPasskeySignIn(
	rp: RelyingParty,
	response: AuthenticationResponseJSON,
	expectedChallenge: string,
	passkey: StoredPasskey,
	userId: string,
): Promise<number | null> {
	// A discoverable credential names its owner; it has to be who we stored it for.
	const handle = response.response.userHandle;
	if (handle && Buffer.from(handle, "base64url").toString("utf8") !== userId) {
		return null;
	}
	try {
		const { verified, authenticationInfo } = await verifyAuthenticationResponse(
			{
				response,
				expectedChallenge,
				expectedOrigin: rp.origins,
				expectedRPID: rp.id,
				requireUserVerification: true,
				credential: {
					id: passkey.id,
					publicKey: new Uint8Array(passkey.publicKey),
					counter: passkey.counter,
					transports: passkey.transports ?? undefined,
				},
			},
		);
		return verified ? authenticationInfo.newCounter : null;
	} catch {
		return null;
	}
}
