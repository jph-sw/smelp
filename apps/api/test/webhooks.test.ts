import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");
const { deliverDue, pruneDeliveries, webhooksIdle } = await import(
	"../src/lib/webhooks"
);
const { isPrivateAddress, outboundRefusal } = await import(
	"../src/lib/outbound-address"
);

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "webhook_tests";
const PROJECT = "WHK";
const PRIVATE_PROJECT = "WHP";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

const clientWith = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.12" } });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`wh-${name}-${userCount}@example.test`,
		name,
		`wh-${name}-${userCount}`,
		"correct-horse-battery",
	);
	return {
		id: user.id,
		client: clientWith(
			new Headers({ cookie: `auth_session=${session.authSessionToken}` }),
		),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

async function addMember(spaceId: string, userId: string, role: string) {
	const member = {
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	};
	await sql`INSERT INTO auth_space_member ${sql(member)}`;
}

type Received = { headers: Headers; body: string };

// A local receiver that records each delivery and answers with whatever status
// the test asks for next.
let received: Received[] = [];
let answers: number[] = [];
const listener = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(request) {
		received.push({ headers: request.headers, body: await request.text() });
		return new Response("ok", { status: answers.shift() ?? 200 });
	},
});
const listenerUrl = `http://127.0.0.1:${listener.port}/hook`;

function verify(secret: string, delivery: Received) {
	const timestamp = delivery.headers.get("x-smelp-timestamp") ?? "";
	const expected = Buffer.from(
		`sha256=${createHmac("sha256", secret).update(`${timestamp}.${delivery.body}`).digest("hex")}`,
	);
	const given = Buffer.from(delivery.headers.get("x-smelp-signature") ?? "");
	return expected.length === given.length && timingSafeEqual(expected, given);
}

async function settle() {
	await eventBus.drain();
	await webhooksIdle();
}

let admin: User;
let member: User;
let stateIds: string[];

async function newItem(projectId = PROJECT) {
	const state =
		projectId === PROJECT
			? (stateIds[0] ?? "")
			: ((await admin.client.states.find({ projectId }))[0]?.id ?? "");
	const item = await admin.client.issue.create({
		title: "Hooked item",
		description: "",
		state,
		workspaceId: WORKSPACE,
		projectId,
	});
	return item.id;
}

beforeAll(async () => {
	process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
	admin = await createUser("admin");
	member = await createUser("member");
	await admin.client.workspace.create({ name: "Webhook tests" });
	await admin.client.project.create({
		id: PROJECT,
		name: "Webhooks",
		description: "",
		access: "public",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	await admin.client.project.create({
		id: PRIVATE_PROJECT,
		name: "Secret webhooks",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	await addMember(WORKSPACE, member.id, "member");
	await addMember(PROJECT, member.id, "member");
	stateIds = (await admin.client.states.find({ projectId: PROJECT })).map(
		(state) => state.id,
	);
	await settle();
});

afterAll(() => {
	listener.stop(true);
	delete process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES;
});

async function reset() {
	await settle();
	await sql`DELETE FROM webhook WHERE workspaceId = ${WORKSPACE}`;
	received = [];
	answers = [];
}

describe("delivering", () => {
	test("a state change reaches the listener with a signature that checks out", async () => {
		await reset();
		const issueId = await newItem();
		const webhook = await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			url: listenerUrl,
			events: ["issue.status_changed"],
		});
		expect(webhook.secret).toStartWith("whsec_");

		await admin.client.issue.update({ id: issueId, state: stateIds[1] });
		await settle();

		expect(received).toHaveLength(1);
		const delivery = received[0] as Received;
		expect(verify(webhook.secret, delivery)).toBe(true);
		expect(verify("someone else's secret", delivery)).toBe(false);
		expect(delivery.headers.get("x-smelp-event")).toBe("issue.status_changed");
		expect(delivery.headers.get("content-type")).toBe("application/json");
		const body = JSON.parse(delivery.body);
		expect(body).toMatchObject({
			type: "issue.status_changed",
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			entityId: issueId,
			actorId: admin.id,
			payload: { oldValue: stateIds[0], newValue: stateIds[1] },
		});
		expect(delivery.headers.get("x-smelp-event-id")).toBe(body.id);
		expect(Date.parse(body.createdAt)).toBeGreaterThan(Date.now() - 60_000);

		const [logged] = await admin.client.webhooks.deliveries({
			webhookId: webhook.id,
		});
		expect(logged).toMatchObject({
			status: "succeeded",
			attempts: 1,
			responseStatus: 200,
			eventId: body.id,
			nextAttemptAt: null,
		});
	});

	test("only the events a webhook picked are sent", async () => {
		await reset();
		await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			url: listenerUrl,
			events: ["comment.created"],
		});
		const issueId = await newItem();
		await admin.client.issue.update({ id: issueId, state: stateIds[1] });
		await settle();
		expect(received).toHaveLength(0);

		await admin.client.comments.create({ issueId, body: "Hello" });
		await settle();
		expect(received.map((d) => d.headers.get("x-smelp-event"))).toEqual([
			"comment.created",
		]);
	});

	test("a project webhook hears only its project, and a workspace one only public projects", async () => {
		await reset();
		await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PRIVATE_PROJECT,
			url: `${listenerUrl}?scope=private`,
			events: ["issue.created"],
		});
		await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			url: `${listenerUrl}?scope=workspace`,
			events: ["issue.created"],
		});

		const publicItem = await newItem(PROJECT);
		const privateItem = await newItem(PRIVATE_PROJECT);
		await settle();

		const seen = received.map((d) => {
			const body = JSON.parse(d.body);
			return [body.entityId, body.projectId];
		});
		expect(seen).toHaveLength(2);
		expect(seen).toContainEqual([publicItem, PROJECT]);
		expect(seen).toContainEqual([privateItem, PRIVATE_PROJECT]);
	});

	test("a paused webhook gets nothing", async () => {
		await reset();
		const webhook = await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			url: listenerUrl,
			events: ["issue.created"],
		});
		await admin.client.webhooks.update({
			webhookId: webhook.id,
			active: false,
		});
		await newItem();
		await settle();
		expect(received).toHaveLength(0);
	});

	test("a failed delivery is retried later, and can be redelivered", async () => {
		await reset();
		const webhook = await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			url: listenerUrl,
			events: ["issue.created"],
		});
		answers = [500];
		await newItem();
		await settle();

		const [failed] = await admin.client.webhooks.deliveries({
			webhookId: webhook.id,
		});
		expect(failed).toMatchObject({
			status: "pending",
			attempts: 1,
			responseStatus: 500,
			error: "The address answered 500",
		});
		expect(failed?.nextAttemptAt).toBeGreaterThan(Date.now());

		await deliverDue(Date.now() + 60_000);
		await settle();
		const [retried] = await admin.client.webhooks.deliveries({
			webhookId: webhook.id,
		});
		expect(retried).toMatchObject({
			id: failed?.id,
			status: "succeeded",
			attempts: 2,
		});
		expect(received).toHaveLength(2);
		const [first, second] = received as [Received, Received];
		expect(JSON.parse(second.body).id).toBe(JSON.parse(first.body).id);

		const again = await admin.client.webhooks.redeliver({
			deliveryId: retried?.id ?? "",
		});
		await settle();
		expect(again.id).not.toBe(retried?.id);
		expect(received).toHaveLength(3);
		expect(received[2]?.headers.get("x-smelp-delivery")).toBe(again.id);
		expect(received[2]?.body).toBe(first.body);
		const log = await admin.client.webhooks.deliveries({
			webhookId: webhook.id,
		});
		expect(log.map((d) => d.status)).toEqual(["succeeded", "succeeded"]);
	});

	test("a delivery that keeps failing gives up", async () => {
		await reset();
		const webhook = await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			url: listenerUrl,
			events: ["issue.created"],
		});
		answers = Array(10).fill(503);
		await newItem();
		await settle();
		for (let hour = 1; hour <= 8; hour++) {
			await deliverDue(Date.now() + hour * 6 * 3_600_000);
			await settle();
		}
		const [gaveUp] = await admin.client.webhooks.deliveries({
			webhookId: webhook.id,
		});
		expect(gaveUp).toMatchObject({
			status: "failed",
			attempts: 6,
			nextAttemptAt: null,
		});
		expect(received).toHaveLength(6);
	});

	test("old finished deliveries are pruned", async () => {
		await reset();
		const webhook = await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			url: listenerUrl,
			events: ["issue.created"],
		});
		await newItem();
		await settle();
		await pruneDeliveries(Date.now() + 15 * 24 * 3_600_000);
		expect(
			await admin.client.webhooks.deliveries({ webhookId: webhook.id }),
		).toEqual([]);
	});
});

describe("managing", () => {
	test("the secret is only shown when it is made", async () => {
		await reset();
		const webhook = await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			url: listenerUrl,
			events: ["issue.created"],
		});
		const { webhooks, eventTypes } = await admin.client.webhooks.find({
			workspaceId: WORKSPACE,
		});
		expect(eventTypes).toContain("issue.status_changed");
		expect(webhooks).toEqual([
			{
				id: webhook.id,
				workspaceId: WORKSPACE,
				projectId: null,
				url: listenerUrl,
				events: ["issue.created"],
				active: true,
				createdAt: webhook.createdAt,
			},
		]);
		const regenerated = await admin.client.webhooks.regenerateSecret({
			webhookId: webhook.id,
		});
		expect(regenerated.secret).not.toBe(webhook.secret);
	});

	test("only admins of the scope can manage webhooks", async () => {
		await reset();
		await expectCode(
			member.client.webhooks.find({ workspaceId: WORKSPACE }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.webhooks.create({
				workspaceId: WORKSPACE,
				projectId: PROJECT,
				url: listenerUrl,
				events: ["issue.created"],
			}),
			"FORBIDDEN",
		);
		const webhook = await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			url: listenerUrl,
			events: ["issue.created"],
		});
		await expectCode(
			member.client.webhooks.delete({ webhookId: webhook.id }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.webhooks.deliveries({ webhookId: webhook.id }),
			"FORBIDDEN",
		);
		// A project can't be filed under another workspace.
		await admin.client.workspace.create({ name: "Webhook other" });
		await expectCode(
			admin.client.webhooks.find({
				workspaceId: "webhook_other",
				projectId: PROJECT,
			}),
			"NOT_FOUND",
		);
	});

	test("unknown events and empty lists are refused", async () => {
		await expectCode(
			admin.client.webhooks.create({
				workspaceId: WORKSPACE,
				url: listenerUrl,
				// @ts-expect-error not an event a webhook can get
				events: ["workspace.member_invited"],
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.webhooks.create({
				workspaceId: WORKSPACE,
				url: listenerUrl,
				events: [],
			}),
			"BAD_REQUEST",
		);
	});

	test("deleting a webhook removes it and its log", async () => {
		await reset();
		const webhook = await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			url: listenerUrl,
			events: ["issue.created"],
		});
		await newItem();
		await settle();
		await admin.client.webhooks.delete({ webhookId: webhook.id });
		const left = await sql`
			SELECT 1 FROM webhook_delivery WHERE webhookId = ${webhook.id}
		`;
		expect(left).toHaveLength(0);
	});
});

describe("private addresses", () => {
	test("are refused unless the instance allows them", async () => {
		process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "false";
		try {
			for (const url of [
				listenerUrl,
				"http://localhost/hook",
				"http://[::1]/hook",
				"http://10.1.2.3/hook",
				"http://169.254.169.254/latest/meta-data",
				"http://[::ffff:127.0.0.1]/hook",
			]) {
				await expectCode(
					admin.client.webhooks.create({
						workspaceId: WORKSPACE,
						url,
						events: ["issue.created"],
					}),
					"BAD_REQUEST",
				);
			}
			expect(await outboundRefusal("ftp://example.com/")).not.toBeNull();
		} finally {
			process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
		}
	});

	test("are checked again at delivery, so a webhook made while allowed stops", async () => {
		await reset();
		const webhook = await admin.client.webhooks.create({
			workspaceId: WORKSPACE,
			projectId: PROJECT,
			url: listenerUrl,
			events: ["issue.created"],
		});
		process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "false";
		try {
			await newItem();
			await settle();
		} finally {
			process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
		}
		expect(received).toHaveLength(0);
		const [refused] = await admin.client.webhooks.deliveries({
			webhookId: webhook.id,
		});
		expect(refused?.error).toContain("private network");
	});

	test("classifies addresses", () => {
		for (const address of [
			"127.0.0.1",
			"10.0.0.1",
			"172.20.1.1",
			"192.168.1.1",
			"100.64.0.1",
			"0.0.0.0",
			"::1",
			"fd00::1",
			"fe80::1",
			"::ffff:7f00:1",
			"not an address",
		]) {
			expect(isPrivateAddress(address)).toBe(true);
		}
		for (const address of ["93.184.216.34", "2606:4700::1111", "1.1.1.1"]) {
			expect(isPrivateAddress(address)).toBe(false);
		}
	});
});
