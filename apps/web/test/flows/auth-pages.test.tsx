import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { toast } from "#/components/ui/toast";
import { fakeApi, RpcError, type RpcHandler, renderApp } from "#/test/app";
import { cleanup, screen, waitFor } from "#/test/dom";

const me = { id: "user-1", email: "ada@example.test", displayName: "Ada" };

let signedIn: boolean;
let api: ReturnType<typeof fakeApi>;

function serve(overrides: Record<string, RpcHandler> = {}) {
	api = fakeApi({
		"auth/session": () => ({ user: signedIn ? me : null }),
		"instance/status": () => ({
			needsSetup: false,
			signupOpen: true,
			publicAccess: false,
			emailEnabled: true,
			secureCookies: false,
		}),
		"auth/signInOptions": () => ({ providers: [] }),
		"instance/publicWorkspaces": () => [],
		"workspaces/find": () => [{ id: "team", name: "Team" }],
		...overrides,
	});
}

beforeEach(() => {
	signedIn = false;
});

afterEach(() => {
	cleanup();
	toast.dismiss();
	api.restore();
});

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);

describe("sign in", () => {
	test("signing in sends the credentials and leaves for the page asked for", async () => {
		serve({
			"auth/signIn": () => {
				signedIn = true;
				return { user: me };
			},
		});
		const { user, router } = await renderApp(
			"/signin?redirect=/forgot-password",
		);
		await user.type(field("Email"), me.email);
		await user.type(field("Password"), "correct horse");
		await user.click(screen.getByRole("button", { name: "Sign in" }));

		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/forgot-password"),
		);
		expect(api.inputsTo("auth/signIn")).toEqual([
			{ email: me.email, password: "correct horse" },
		]);
	});

	test("wrong credentials keep the page and say why", async () => {
		serve({
			"auth/signIn": () =>
				new RpcError(401, "UNAUTHORIZED", "Invalid credentials"),
		});
		const { user, router } = await renderApp("/signin");
		await user.type(field("Email"), me.email);
		await user.type(field("Password"), "wrong");
		await user.click(screen.getByRole("button", { name: "Sign in" }));

		expect(await screen.findByText("Invalid credentials")).toBeTruthy();
		expect(router.state.location.pathname).toBe("/signin");
		expect(signedIn).toBe(false);
	});

	test("a missing password is caught before anything is sent", async () => {
		serve();
		const { user } = await renderApp("/signin");
		await user.type(field("Email"), me.email);
		await user.click(screen.getByRole("button", { name: "Sign in" }));

		expect(await screen.findByText("Enter your password.")).toBeTruthy();
		expect(api.inputsTo("auth/signIn")).toEqual([]);
	});

	test("each single sign-on provider gets its own button", async () => {
		serve({
			"auth/signInOptions": () => ({
				providers: [
					{ id: "default", label: "Sign in with Authentik" },
					{ id: "google", label: "Sign in with Google" },
				],
			}),
		});
		await renderApp("/signin?redirect=/team&invite=abc");
		const authentik = await screen.findByRole("link", {
			name: "Sign in with Authentik",
		});
		const google = screen.getByRole("link", { name: "Sign in with Google" });
		expect(authentik.getAttribute("href")).toBe(
			"/api/auth/oidc/default/start?invite=abc&next=%2Fteam",
		);
		expect(google.getAttribute("href")).toBe(
			"/api/auth/oidc/google/start?invite=abc&next=%2Fteam",
		);
	});

	test("a signed-in visitor goes straight to the page asked for", async () => {
		signedIn = true;
		serve();
		const { router } = await renderApp("/signin?redirect=/forgot-password");
		expect(router.state.location.pathname).toBe("/forgot-password");
	});
});

describe("sign up", () => {
	test("a new account is created and goes on to create a workspace", async () => {
		serve({
			"auth/signUp": () => {
				signedIn = true;
				return { user: me, workspaceId: null };
			},
		});
		const { user, router } = await renderApp("/signup");
		await user.type(field("Email"), me.email);
		await user.type(field("Full name"), "Ada Lovelace");
		await user.type(field("Display name"), "Ada");
		await user.type(field("Password"), "a long passphrase");
		await user.click(screen.getByRole("button", { name: "Sign up" }));

		await waitFor(() =>
			expect(api.inputsTo("auth/signUp")).toEqual([
				{
					email: me.email,
					fullName: "Ada Lovelace",
					displayName: "Ada",
					password: "a long passphrase",
				},
			]),
		);
		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/create-workspace"),
		);
	});

	test("a short password is refused before anything is sent", async () => {
		serve();
		const { user } = await renderApp("/signup");
		await user.type(field("Email"), me.email);
		await user.type(field("Full name"), "Ada Lovelace");
		await user.type(field("Display name"), "Ada");
		await user.type(field("Password"), "short");
		await user.click(screen.getByRole("button", { name: "Sign up" }));

		expect(await screen.findByText("Use at least 10 characters.")).toBeTruthy();
		expect(api.inputsTo("auth/signUp")).toEqual([]);
	});

	test("closed sign-ups point back to sign in", async () => {
		serve({
			"instance/status": () => ({
				needsSetup: false,
				signupOpen: false,
				publicAccess: false,
				emailEnabled: false,
				secureCookies: false,
			}),
		});
		await renderApp("/signup");
		expect(
			screen.getByRole("heading", { name: "Sign-ups are closed" }),
		).toBeTruthy();
		expect(screen.getByRole("link", { name: "Sign in instead" })).toBeTruthy();
	});
});

describe("forgot password", () => {
	test("asking for a link confirms where it went", async () => {
		serve({ "auth/requestPasswordReset": () => ({}) });
		const { user } = await renderApp("/forgot-password");
		await user.type(field("Email"), ` ${me.email}`);
		await user.click(screen.getByRole("button", { name: "Email me a link" }));

		expect(
			await screen.findByText(
				new RegExp(`If there's an account for ${me.email}`),
			),
		).toBeTruthy();
		expect(api.inputsTo("auth/requestPasswordReset")).toEqual([
			{ email: me.email },
		]);
	});
});
