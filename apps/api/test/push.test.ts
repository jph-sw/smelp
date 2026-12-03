import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	spyOn,
	test,
} from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");
const { notificationsIdle } = await import("../src/lib/notifications");
const { encrypt } = await import("../src/lib/web-push");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "push_tests";
const PROJECT = "PSH";

const fromBase64url = (text: string) =>
	new Uint8Array(Buffer.from(text, "base64url"));
const base64url = (bytes: ArrayBuffer | Uint8Array) =>
	Buffer.from(new Uint8Array(bytes)).toString("base64url");

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`push-${name}-${userCount}@example.test`,
		name,
		`push-${name}-${userCount}`,
		"correct-horse-battery",
	);
	return {
		id: user.id,
		displayName: user.displayName,
		client: createRouterClient(router, {
			context: {
				headers: new Headers({
					cookie: `auth_session=${session.authSessionToken}`,
				}),
				ip: "198.51.100.30",
			},
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

const mention = (user: User) => `@[${user.displayName}](user:${user.id})`;

// A browser's side of a subscription: its key pair and auth secret, so a test
// can read what smelp pushed to it the way the browser would.
async function fakeBrowser() {
	const pair = (await crypto.subtle.generateKey(
		{ name: "ECDH", namedCurve: "P-256" },
		true,
		["deriveBits"],
	)) as CryptoKeyPair;
	const authSecret = crypto.getRandomValues(new Uint8Array(16));
	const endpoint = `https://push.example.test/send/${crypto.randomUUID()}`;
	const subscription = {
		endpoint,
		keys: {
			p256dh: base64url(await crypto.subtle.exportKey("raw", pair.publicKey)),
			auth: base64url(authSecret),
		},
	};

	async function hkdf(
		salt: Uint8Array<ArrayBuffer>,
		secret: ArrayBuffer | Uint8Array<ArrayBuffer>,
		info: string | Uint8Array<ArrayBuffer>,
		bytes: number,
	) {
		const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, [
			"deriveBits",
		]);
		return new Uint8Array(
			await crypto.subtle.deriveBits(
				{
					name: "HKDF",
					hash: "SHA-256",
					salt,
					info:
						typeof info === "string" ? new TextEncoder().encode(info) : info,
				},
				key,
				bytes * 8,
			),
		);
	}

	// RFC 8291 from the receiving end.
	async function decrypt(body: Uint8Array) {
		const salt = body.slice(0, 16);
		const idLength = body[20] ?? 0;
		const senderPublic = body.slice(21, 21 + idLength);
		const shared = await crypto.subtle.deriveBits(
			{
				name: "ECDH",
				public: await crypto.subtle.importKey(
					"raw",
					senderPublic,
					{ name: "ECDH", namedCurve: "P-256" },
					false,
					[],
				),
			},
			pair.privateKey,
			256,
		);
		const inputKey = await hkdf(
			authSecret,
			shared,
			new Uint8Array([
				...new TextEncoder().encode("WebPush: info\0"),
				...fromBase64url(subscription.keys.p256dh),
				...senderPublic,
			]),
			32,
		);
		const contentKey = await hkdf(
			salt,
			inputKey,
			"Content-Encoding: aes128gcm\0",
			16,
		);
		const nonce = await hkdf(salt, inputKey, "Content-Encoding: nonce\0", 12);
		const plain = new Uint8Array(
			await crypto.subtle.decrypt(
				{ name: "AES-GCM", iv: nonce },
				await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, [
					"decrypt",
				]),
				body.slice(21 + idLength),
			),
		);
		expect(plain[plain.length - 1]).toBe(2);
		return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
	}

	return { subscription, decrypt };
}

type Sent = { url: string; headers: Headers; body: Uint8Array };
let sent: Sent[] = [];
let pushStatus = 201;
const fetchSpy = spyOn(globalThis, "fetch");

let owner: User;
let alice: User;
let stateId: string;

beforeAll(async () => {
	// The fake push service's address doesn't resolve, so skip the lookup.
	process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
	fetchSpy.mockImplementation((async (
		input: string | URL | Request,
		init?: RequestInit,
	) => {
		sent.push({
			url: String(input),
			headers: new Headers(init?.headers),
			body: init?.body as Uint8Array,
		});
		return new Response(null, { status: pushStatus });
	}) as typeof fetch);

	owner = await createUser("owner");
	alice = await createUser("alice");
	await owner.client.workspace.create({ name: "Push tests" });
	await owner.client.project.create({
		id: PROJECT,
		name: "Push project",
		description: "",
		access: "public",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	await addMember(WORKSPACE, alice.id, "member");
	await addMember(PROJECT, alice.id, "member");
	stateId =
		(await owner.client.states.find({ projectId: PROJECT }))[0]?.id ?? "";
});

afterAll(() => {
	fetchSpy.mockRestore();
	delete process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES;
});

beforeEach(() => {
	sent = [];
	pushStatus = 201;
});

const newIssue = (title: string, assignee?: string) => ({
	title,
	description: "",
	state: stateId,
	workspaceId: WORKSPACE,
	projectId: PROJECT,
	assignee,
});

describe("encryption", () => {
	test("matches the worked example in RFC 8291", async () => {
		const body = await encrypt(
			"When I grow up, I want to be a watermelon",
			{
				p256dh:
					"BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
				auth: "BTBZMqHH6r4Tts7J_aSIgg",
			},
			{
				salt: fromBase64url("DGv6ra1nlYgDCS1FRnbzlw"),
				publicKey:
					"BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
				privateKey: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
			},
		);
		expect(base64url(body)).toBe(
			"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
		);
	});
});

describe("VAPID keys", () => {
	test("are made once and kept in instance settings", async () => {
		const { publicKey } = await alice.client.auth.pushPublicKey();
		expect(fromBase64url(publicKey)).toHaveLength(65);
		expect((await owner.client.auth.pushPublicKey()).publicKey).toBe(publicKey);
		const rows = (await sql`
			SELECT key FROM instance_setting WHERE key LIKE 'vapid%' ORDER BY key
		`) as { key: string }[];
		expect(rows.map((row) => row.key)).toEqual([
			"vapidPrivateKey",
			"vapidPublicKey",
		]);
	});

	test("need a signed-in user", async () => {
		const anonymous = createRouterClient(router, {
			context: { headers: new Headers(), ip: "198.51.100.31" },
		});
		expect(anonymous.auth.pushPublicKey()).rejects.toMatchObject({
			code: "UNAUTHORIZED",
		});
	});
});

describe("subscribing", () => {
	test("refuses addresses that aren't https or that point inside the network", async () => {
		const { subscription } = await fakeBrowser();
		expect(
			alice.client.auth.subscribePush({
				...subscription,
				endpoint: "http://push.example.test/send/1",
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });

		process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "false";
		try {
			expect(
				alice.client.auth.subscribePush({
					...subscription,
					endpoint: "https://127.0.0.1/send/1",
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		} finally {
			process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
		}
	});

	test("refuses keys a browser wouldn't give", async () => {
		const { subscription } = await fakeBrowser();
		expect(
			alice.client.auth.subscribePush({
				...subscription,
				keys: { ...subscription.keys, auth: "c2hvcnQ" },
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(
			alice.client.auth.subscribePush({
				...subscription,
				keys: { ...subscription.keys, p256dh: subscription.keys.auth },
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	test("moves a browser to whoever subscribed it last", async () => {
		const { subscription } = await fakeBrowser();
		await owner.client.auth.subscribePush(subscription);
		await alice.client.auth.subscribePush(subscription);
		const rows = (await sql`
			SELECT userId FROM push_subscription WHERE endpoint = ${subscription.endpoint}
		`) as { userId: string }[];
		expect(rows).toEqual([{ userId: alice.id }]);
		await alice.client.auth.unsubscribePush({
			endpoint: subscription.endpoint,
		});
	});
});

describe("delivery", () => {
	test("a mention reaches every subscribed browser, encrypted and signed", async () => {
		const laptop = await fakeBrowser();
		const phone = await fakeBrowser();
		await alice.client.auth.subscribePush(laptop.subscription);
		await alice.client.auth.subscribePush(phone.subscription);
		const issue = await owner.client.issue.create(newIssue("Pushed item"));
		await notificationsIdle();
		sent = [];

		const comment = await owner.client.comments.create({
			issueId: issue.id,
			body: `look ${mention(alice)}`,
		});
		await notificationsIdle();

		expect(sent.map((push) => push.url).sort()).toEqual(
			[laptop.subscription.endpoint, phone.subscription.endpoint].sort(),
		);
		const push = sent.find(
			(each) => each.url === laptop.subscription.endpoint,
		) as Sent;
		expect(await laptop.decrypt(push.body)).toEqual({
			title: `${owner.displayName} mentioned you on "Pushed item"`,
			body: `look @${alice.displayName}`,
			url: `/${WORKSPACE}/browse/${issue.id}?comment=${comment.id}`,
			tag: issue.id,
		});
		expect(push.headers.get("content-encoding")).toBe("aes128gcm");
		expect(push.headers.get("ttl")).toBe("86400");

		const { publicKey } = await alice.client.auth.pushPublicKey();
		const authorization = push.headers.get("authorization") ?? "";
		const [, token, key] =
			/^vapid t=([^,]+), k=(.+)$/.exec(authorization) ?? [];
		expect(key).toBe(publicKey);
		const [header, claims, signature] = (token ?? "").split(".");
		expect(
			JSON.parse(Buffer.from(claims ?? "", "base64url").toString()),
		).toMatchObject({
			aud: "https://push.example.test",
		});
		const point = fromBase64url(publicKey);
		const verifier = await crypto.subtle.importKey(
			"jwk",
			{
				kty: "EC",
				crv: "P-256",
				x: base64url(point.slice(1, 33)),
				y: base64url(point.slice(33)),
			},
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["verify"],
		);
		expect(
			await crypto.subtle.verify(
				{ name: "ECDSA", hash: "SHA-256" },
				verifier,
				fromBase64url(signature ?? ""),
				new TextEncoder().encode(`${header}.${claims}`),
			),
		).toBe(true);

		for (const browser of [laptop, phone]) {
			await alice.client.auth.unsubscribePush({
				endpoint: browser.subscription.endpoint,
			});
		}
	});

	test("an assignment pushes, a comment on a watched item doesn't by default", async () => {
		const browser = await fakeBrowser();
		await alice.client.auth.subscribePush(browser.subscription);

		const issue = await owner.client.issue.create(
			newIssue("Assigned item", alice.id),
		);
		await notificationsIdle();
		expect(sent).toHaveLength(1);
		expect(await browser.decrypt(sent[0]?.body as Uint8Array)).toMatchObject({
			title: `${owner.displayName} assigned you "Assigned item"`,
			url: `/${WORKSPACE}/browse/${issue.id}`,
		});

		sent = [];
		await owner.client.comments.create({ issueId: issue.id, body: "update" });
		await notificationsIdle();
		expect(sent).toHaveLength(0);

		await alice.client.auth.unsubscribePush({
			endpoint: browser.subscription.endpoint,
		});
	});

	test("a state rule's push names the forge user who moved the item", async () => {
		const browser = await fakeBrowser();
		await alice.client.auth.subscribePush(browser.subscription);
		await alice.client.auth.updateNotificationPreferences({
			status_changed: { push: true },
		});
		try {
			const issue = await owner.client.issue.create(newIssue("Merged item"));
			await alice.client.issue.setWatching({
				issueId: issue.id,
				watching: true,
			});
			sent = [];
			eventBus.emit({
				type: "issue.status_changed",
				entityId: issue.id,
				workspaceId: WORKSPACE,
				actorId: null,
				payload: {
					projectId: PROJECT,
					title: issue.title,
					field: "status",
					oldValue: stateId,
					newValue: stateId,
					oldName: null,
					newName: null,
					provider: "github",
					githubLogin: "octocat",
				},
			});
			await notificationsIdle();
			const pushes = await Promise.all(
				sent.map((push) => browser.decrypt(push.body)),
			);
			expect(pushes).toContainEqual(
				expect.objectContaining({
					title: 'octocat changed the state of "Merged item"',
				}),
			);
		} finally {
			await alice.client.auth.updateNotificationPreferences({
				status_changed: { push: false },
			});
			await alice.client.auth.unsubscribePush({
				endpoint: browser.subscription.endpoint,
			});
		}
	});

	test("follows the push preference for each kind", async () => {
		const quiet = await createUser("quiet");
		await addMember(WORKSPACE, quiet.id, "member");
		await addMember(PROJECT, quiet.id, "member");
		const browser = await fakeBrowser();
		await quiet.client.auth.subscribePush(browser.subscription);
		await quiet.client.auth.updateNotificationPreferences({
			mention: { push: false },
		});

		const issue = await owner.client.issue.create(newIssue("Quiet item"));
		await owner.client.comments.create({
			issueId: issue.id,
			body: `hey ${mention(quiet)}`,
		});
		await notificationsIdle();
		expect(sent).toHaveLength(0);
	});

	test("forgets a browser the push service no longer knows", async () => {
		const browser = await fakeBrowser();
		await alice.client.auth.subscribePush(browser.subscription);
		pushStatus = 410;

		await owner.client.issue.create(newIssue("Gone item", alice.id));
		await notificationsIdle();
		expect(sent).toHaveLength(1);
		const rows = await sql`
			SELECT 1 FROM push_subscription WHERE endpoint = ${browser.subscription.endpoint}
		`;
		expect(rows).toHaveLength(0);
	});

	test("keeps a browser when the push service fails for another reason", async () => {
		const browser = await fakeBrowser();
		await alice.client.auth.subscribePush(browser.subscription);
		pushStatus = 500;

		await owner.client.issue.create(newIssue("Flaky item", alice.id));
		await notificationsIdle();
		expect(sent).toHaveLength(1);
		const rows = await sql`
			SELECT 1 FROM push_subscription WHERE endpoint = ${browser.subscription.endpoint}
		`;
		expect(rows).toHaveLength(1);
		await alice.client.auth.unsubscribePush({
			endpoint: browser.subscription.endpoint,
		});
	});
});
