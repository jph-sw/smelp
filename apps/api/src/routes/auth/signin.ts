import { ORPCError } from "@orpc/server";
import { setCookie } from "@orpc/server/helpers";
import { Auth } from "@smelp/auth";
import type { tables } from "@smelp/db";
import * as v from "valibot";
import { useSecureCookies } from "../../lib/cookies";
import { enforceRateLimit, RateLimiter } from "../../lib/rate-limit";
import { createSignInChallenge } from "../../lib/two-factor";
import { base } from "../../orpc";

const auth = new Auth();

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const attemptsByAccount = new RateLimiter(10, FIFTEEN_MINUTES);
const attemptsByIp = new RateLimiter(50, FIFTEEN_MINUTES);

const accountKeyFor = (ip: string, email: string) =>
	`${ip}:${email.toLowerCase()}`;

// A fresh password shouldn't stay locked out by failed attempts with the old one.
export function clearSignInAttempts(ip: string, email: string) {
	attemptsByAccount.reset(accountKeyFor(ip, email));
}

const Params = v.object({
	email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email()),
	password: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
});

export function setSessionCookie(
	resHeaders: Headers | undefined,
	token: string,
) {
	setCookie(resHeaders, "auth_session", token, {
		httpOnly: true,
		secure: useSecureCookies(),
		sameSite: "lax",
		path: "/",
		maxAge: auth.authSessionExpiresInSeconds,
	});
}

export const publicUser = (user: tables["auth_user"]) => ({
	id: user.id,
	email: user.email,
	fullName: user.fullName,
	displayName: user.displayName,
});

export const signIn = base.input(Params).handler(async ({ input, context }) => {
	// Scoped to the IP as well, so nobody can lock another person out by email alone.
	const accountKey = accountKeyFor(context.ip, input.email);
	enforceRateLimit(attemptsByAccount, accountKey);
	enforceRateLimit(attemptsByIp, context.ip);

	const result = await auth.signIn(
		input.email,
		input.password,
		context.headers.get("user-agent"),
	);

	if (result == null) {
		throw new ORPCError("UNAUTHORIZED", { message: "Invalid credentials" });
	}

	attemptsByAccount.reset(accountKey);

	// No session yet: the browser trades this challenge and a code for one.
	if (result.twoFactorRequired) {
		return {
			twoFactorRequired: true as const,
			challenge: await createSignInChallenge(result.user.id),
		};
	}

	setSessionCookie(context.resHeaders, result.session.authSessionToken);

	return { twoFactorRequired: false as const, user: publicUser(result.user) };
});
