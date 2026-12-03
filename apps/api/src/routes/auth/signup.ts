import { ORPCError } from "@orpc/server";
import { setCookie } from "@orpc/server/helpers";
import { Auth } from "@smelp/auth";
import { DB, type tables, Utils } from "@smelp/db";
import { SQL } from "bun";
import * as v from "valibot";
import { useSecureCookies } from "../../lib/cookies";
import { emailVerificationLink } from "../../lib/email-verification";
import { isFirstRun, isSignupOpen } from "../../lib/instance";
import {
	announceJoin,
	claimInvite,
	findUsableInvite,
	inviteRefused,
} from "../../lib/invites";
import { isMailEnabled } from "../../lib/mail";
import { enforceRateLimit, RateLimiter } from "../../lib/rate-limit";
import { SecretTokenInput } from "../../lib/tokens";
import { base } from "../../orpc";

const auth = new Auth();
const sql = new DB().sqlite;
const utils = new Utils();

const signUpsByIp = new RateLimiter(10, 60 * 60 * 1000);

const Params = v.object({
	email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email()),
	fullName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
	displayName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40)),
	password: v.pipe(v.string(), v.minLength(10), v.maxLength(64)),
	inviteToken: v.optional(SecretTokenInput),
});

export const signUp = base.input(Params).handler(async ({ input, context }) => {
	enforceRateLimit(signUpsByIp, context.ip);

	let member: tables["auth_space_member"] | undefined;
	try {
		const { session, user } = await auth.signUp(
			input.email,
			input.fullName,
			input.displayName,
			input.password,
			async () => {
				const firstRun = await isFirstRun();
				const signupOpen = await isSignupOpen();
				const invite =
					input.inviteToken !== undefined
						? await findUsableInvite(input.inviteToken)
						: undefined;
				if (!(firstRun || signupOpen || invite !== undefined)) {
					throw new ORPCError("FORBIDDEN", {
						message: "Sign-ups are closed. Ask an admin for an invite link.",
					});
				}

				// The first account is the instance admin, and an invite sent to this
				// address proves it. A link that names no address proves nothing.
				const addressProven =
					firstRun || (invite !== undefined && invite.email !== null);
				return {
					role: firstRun ? "admin" : "user",
					emailVerified: addressProven || !isMailEnabled(),
					// In the sign-up's transaction, so the account and the use of its
					// invite exist together or not at all.
					created: async (created) => {
						if (invite === undefined) return;
						const claim = await claimInvite(sql, invite, created);
						if (!claim.ok) throw inviteRefused(claim.error);
						member = claim.member;
					},
				};
			},
			context.headers.get("user-agent"),
		);

		if (user.emailVerified === 0) {
			emailVerificationLink(user.id, user.email).catch((error) => {
				utils.logger.error(`Couldn't send a verification email: ${error}`);
			});
		}

		setCookie(context.resHeaders, "auth_session", session.authSessionToken, {
			httpOnly: true,
			secure: useSecureCookies(),
			sameSite: "lax",
			path: "/",
			maxAge: auth.authSessionExpiresInSeconds,
		});

		return {
			workspaceId: member ? await announceJoin(member) : null,
			user: {
				id: user.id,
				email: user.email,
				fullName: user.fullName,
				displayName: user.displayName,
			},
		};
	} catch (error) {
		if (
			error instanceof SQL.SQLiteError &&
			error.code === "SQLITE_CONSTRAINT_UNIQUE"
		) {
			if (error.message.includes("auth_user.displayName")) {
				throw new ORPCError("CONFLICT", {
					message: "That display name is already taken",
				});
			}

			throw new ORPCError("CONFLICT", {
				message: "Email already registered",
			});
		}
		throw error;
	}
});
