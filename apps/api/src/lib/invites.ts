import { ORPCError } from "@orpc/server";
import { DB, type tables } from "@smelp/db";
import { eventBus } from "@smelp/events";
import { displayNameOf } from "./names";
import { hashSecretToken } from "./tokens";

const sql = new DB().sqlite;

export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export async function findUsableInvite(token: string) {
	const tokenHash = hashSecretToken(token);
	return (
		await sql`
			SELECT * FROM auth_space_invite
			WHERE tokenHash = ${tokenHash}
				AND acceptedAt IS NULL
				AND expiresAt > ${Date.now()}
		`
	)[0] as tables["auth_space_invite"] | undefined;
}

export type InviteClaim =
	| { ok: true; member: tables["auth_space_member"] }
	| { ok: false; error: "used" | "wrong_email" };

// Uses up the invite and makes the user a member. Run it in the transaction that
// depends on it: the conditional update is what makes a link single-use, and a
// rollback hands the link back.
export async function claimInvite(
	tx: typeof sql,
	invite: tables["auth_space_invite"],
	user: { id: string; email: string },
): Promise<InviteClaim> {
	if (invite.email !== null && invite.email !== user.email.toLowerCase()) {
		return { ok: false, error: "wrong_email" };
	}

	const now = Date.now();
	const claimed = await tx`
		UPDATE auth_space_invite SET acceptedAt = ${now}
		WHERE id = ${invite.id} AND acceptedAt IS NULL
		RETURNING id
	`;
	if (claimed.length === 0) return { ok: false, error: "used" };

	const member: tables["auth_space_member"] = {
		id: crypto.randomUUID(),
		spaceId: invite.spaceId,
		userId: user.id,
		role: invite.role,
		createdAt: now,
	};
	await tx`INSERT INTO auth_space_member ${tx(member)}`;
	return { ok: true, member };
}

export const invalidInviteLink = () =>
	new ORPCError("NOT_FOUND", {
		message: "This invite link is invalid or has expired.",
	});

export const inviteRefused = (error: "used" | "wrong_email") =>
	error === "wrong_email"
		? new ORPCError("FORBIDDEN", {
				message: "This invite is for a different email address.",
			})
		: invalidInviteLink();

// Call after the claim's transaction commits, so the activity log never shows a
// join that was rolled back.
export async function announceJoin(member: tables["auth_space_member"]) {
	const workspace = (
		await sql`SELECT id FROM workspace WHERE spaceId = ${member.spaceId}`
	)[0] as Pick<tables["workspace"], "id"> | undefined;

	eventBus.emit({
		type: "workspace.member_joined",
		workspaceId: workspace?.id ?? "",
		actorId: member.userId,
		entityId: member.id,
		payload: {
			userId: member.userId,
			userName: await displayNameOf(member.userId),
			role: member.role,
		},
	});

	return workspace?.id ?? null;
}
