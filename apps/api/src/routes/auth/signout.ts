import { deleteCookie, getCookie } from "@orpc/server/helpers";
import { Auth } from "@smelp/auth";
import { base } from "../../orpc";

const auth = new Auth();

export const signOut = base.handler(async ({ context }) => {
	const token = getCookie(context.headers, "auth_session");

	if (token != null) {
		await auth.invalidateAuthSessionToken(token);
	}

	deleteCookie(context.resHeaders, "auth_session", { path: "/" });

	return { success: true };
});
