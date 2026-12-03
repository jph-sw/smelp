import { ORPCError } from "@orpc/server";
import { Auth } from "@smelp/auth";
import * as v from "valibot";
import { requireSession } from "../../lib/access";
import { base } from "../../orpc";

const auth = new Auth();

export const listSessions = base.handler(async ({ context }) => {
	const session = await requireSession(context.headers);
	return (await auth.listUserSessions(session.userId)).map((row) => ({
		id: row.id,
		userAgent: row.userAgent,
		createdAt: row.createdAt,
		lastActiveAt: row.tokenLastVerifiedAt,
		current: row.id === session.id,
	}));
});

export const revokeSession = base
	.input(v.object({ id: v.pipe(v.string(), v.minLength(1), v.maxLength(64)) }))
	.handler(async ({ input, context }) => {
		const session = await requireSession(context.headers);
		// Signing out here goes through signOut, which also clears the cookie.
		if (input.id === session.id) {
			throw new ORPCError("BAD_REQUEST", {
				message: "That's this browser. Sign out instead.",
			});
		}
		if (!(await auth.invalidateUserSession(session.userId, input.id))) {
			throw new ORPCError("NOT_FOUND");
		}
		return { success: true };
	});

export const revokeOtherSessions = base.handler(async ({ context }) => {
	const session = await requireSession(context.headers);
	const revoked = await auth.invalidateOtherUserSessions(
		session.userId,
		session.id,
	);
	return { revoked };
});
