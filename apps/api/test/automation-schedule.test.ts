import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");
const { notificationsIdle } = await import("../src/lib/notifications");
const { webhooksIdle } = await import("../src/lib/webhooks");
const { latestSlot, MAX_ITEMS_PER_RUN, runScheduledRules } = await import(
	"../src/lib/automation/schedule"
);

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "automation_schedule_tests";
const STALE = "ASA";
const CAPPED = "ASB";
const WEEKLY = "ASC";
const DUE = "ASD";
const NOTIFY = "ASE";
const PROJECTS = [STALE, CAPPED, WEEKLY, DUE, NOTIFY];

const DAY = 24 * 60 * 60 * 1000;
// Local time, as the scheduler reads hours in the server's time zone.
const at = (month: number, date: number, hour: number, minute = 0) =>
	new Date(2041, month - 1, date, hour, minute).getTime();

const clientWith = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.61" } });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const displayName = `asched-${name}-${userCount}`;
	const { session, user } = await auth.signUp(
		`${displayName}@example.test`,
		`Asched ${name}`,
		displayName,
		"correct-horse-battery",
	);
	return {
		id: user.id,
		displayName,
		client: clientWith(
			new Headers({ cookie: `auth_session=${session.authSessionToken}` }),
		),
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

let admin: User;
let ana: User;
let ben: User;
const todo: Record<string, string> = {};

async function settle() {
	await eventBus.drain();
	await notificationsIdle();
	await webhooksIdle();
}

async function newItem(projectId: string, title: string, assignee?: string) {
	const item = await admin.client.issue.create({
		title,
		description: "",
		state: todo[projectId] as string,
		workspaceId: WORKSPACE,
		projectId,
	});
	if (assignee) await admin.client.issue.update({ id: item.id, assignee });
	await settle();
	return item.id;
}

const touchedAt = (id: string, when: number) =>
	sql`UPDATE issue SET updatedAt = ${when} WHERE id = ${id}`;

const commentsOn = async (id: string) =>
	(await sql`
		SELECT body, authorId, automationRuleName FROM comment WHERE issueId = ${id}
	`) as {
		body: string;
		authorId: string | null;
		automationRuleName: string | null;
	}[];

const inboxOf = async (userId: string, issueId: string) =>
	(await sql`
		SELECT type, actorLogin, readAt FROM notification
		WHERE userId = ${userId} AND issueId = ${issueId}
	`) as { type: string; actorLogin: string | null; readAt: number | null }[];

const runsOf = async (ruleId: string) =>
	(await sql`SELECT * FROM automation_run WHERE ruleId = ${ruleId}`) as {
		issueId: string;
		outcome: string;
		depth: number;
	}[];

async function run(now: number) {
	await runScheduledRules(now);
	await settle();
}

beforeAll(async () => {
	admin = await createUser("admin");
	ana = await createUser("ana");
	ben = await createUser("ben");
	await admin.client.workspace.create({ name: "Automation schedule tests" });
	for (const id of PROJECTS) {
		await admin.client.project.create({
			id,
			name: `Schedule ${id}`,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const states = await admin.client.states.find({ projectId: id });
		todo[id] = states.find((state) => state.name === "Todo")?.id as string;
	}
	for (const user of [ana, ben]) {
		await addMember(WORKSPACE, user.id, "member");
		for (const id of PROJECTS) await addMember(id, user.id, "member");
	}
	await settle();
});

afterAll(async () => {
	await settle();
	await sql`DELETE FROM automation_rule WHERE projectId IN ${sql(PROJECTS)}`;
});

describe("scheduled rules", () => {
	test("a daily rule comments on stale open items and notifies their assignees once per item per run", async () => {
		const now = at(3, 6, 10);
		const stale = [
			await newItem(STALE, "Forgotten one", ana.id),
			await newItem(STALE, "Forgotten two", ben.id),
		];
		const fresh = await newItem(STALE, "Touched lately", ana.id);
		const done = await newItem(STALE, "Finished long ago", ana.id);
		const states = await admin.client.states.find({ projectId: STALE });
		await admin.client.issue.update({
			id: done,
			state: states.find((state) => state.name === "Done")?.id as string,
		});
		await settle();
		for (const id of [...stale, done]) await touchedAt(id, now - 20 * DAY);
		await touchedAt(fresh, now - 2 * DAY);
		// Whatever the items held before, the run is what's checked.
		await sql`DELETE FROM notification WHERE issueId IN ${sql([...stale, fresh, done])}`;

		const rule = await admin.client.automationRules.create({
			projectId: STALE,
			name: "Stale check",
			trigger: { type: "schedule", frequency: "daily", hour: 9 },
			conditions: { query: "is:open updated:<-14d" },
			actions: [
				{ type: "add_comment", body: "Nobody touched this for two weeks." },
				{ type: "notify", to: "assignee" },
			],
		});

		await run(now);

		for (const id of stale) {
			expect(await commentsOn(id)).toEqual([
				{
					body: "Nobody touched this for two weeks.",
					authorId: null,
					automationRuleName: "Stale check",
				},
			]);
		}
		expect(await commentsOn(fresh)).toEqual([]);
		expect(await commentsOn(done)).toEqual([]);
		expect(await inboxOf(ana.id, stale[0] as string)).toEqual([
			{
				type: "automation",
				actorLogin: "Automation: Stale check",
				readAt: null,
			},
		]);
		expect(await inboxOf(ben.id, stale[1] as string)).toEqual([
			{
				type: "automation",
				actorLogin: "Automation: Stale check",
				readAt: null,
			},
		]);
		expect(await inboxOf(ana.id, fresh)).toEqual([]);
		expect(await inboxOf(ana.id, done)).toEqual([]);
		const runs = await runsOf(rule.id);
		expect(runs.map((r) => r.issueId).sort()).toEqual([...stale].sort());
		expect(runs.every((r) => r.outcome === "success" && r.depth === 1)).toBe(
			true,
		);

		// The same slot again, later that day or after a restart, does nothing.
		await run(at(3, 6, 18));
		for (const id of stale) expect(await commentsOn(id)).toHaveLength(1);
		expect(await runsOf(rule.id)).toHaveLength(2);

		// The next morning is the next run: once more per item.
		await sql`UPDATE notification SET readAt = ${now} WHERE issueId IN ${sql(stale)}`;
		await run(at(3, 7, 9, 1));
		for (const id of stale) expect(await commentsOn(id)).toHaveLength(2);
		expect(await runsOf(rule.id)).toHaveLength(4);
		expect((await inboxOf(ana.id, stale[0] as string))[0]?.readAt).toBeNull();

		// Down for three days: the missed mornings run once, not three times.
		await run(at(3, 10, 12));
		for (const id of stale) expect(await commentsOn(id)).toHaveLength(3);
		expect(await runsOf(rule.id)).toHaveLength(6);
	});

	test(`acts on at most ${MAX_ITEMS_PER_RUN} items a run, and the rest next run`, async () => {
		const label = await admin.client.labels.create({
			projectId: CAPPED,
			name: "swept",
			color: "#3b82f6",
		});
		const ids: string[] = [];
		for (let i = 0; i < MAX_ITEMS_PER_RUN + 5; i += 1) {
			const created = await admin.client.issue.create({
				title: `Bulk ${i}`,
				description: "",
				state: todo[CAPPED] as string,
				workspaceId: WORKSPACE,
				projectId: CAPPED,
			});
			ids.push(created.id);
		}
		await settle();
		const rule = await admin.client.automationRules.create({
			projectId: CAPPED,
			name: "Sweep",
			trigger: { type: "schedule", frequency: "daily", hour: 6 },
			conditions: { query: "-label:swept" },
			actions: [{ type: "add_label", labelId: label.id }],
		});
		const swept = async () =>
			(
				(await sql`
					SELECT COUNT(*) AS n FROM issue_label WHERE labelId = ${label.id}
				`) as { n: number }[]
			)[0]?.n;

		await run(at(4, 1, 7));
		expect(await swept()).toBe(MAX_ITEMS_PER_RUN);
		expect(await runsOf(rule.id)).toHaveLength(MAX_ITEMS_PER_RUN);

		await run(at(4, 2, 7));
		expect(await swept()).toBe(ids.length);
	});

	test("a weekly rule runs once a week at its hour on its weekday", async () => {
		expect(
			latestSlot(
				{ type: "schedule", frequency: "weekly", weekday: 3, hour: 9 },
				at(5, 13, 10),
			),
		).toBe(at(5, 8, 9));
		const id = await newItem(WEEKLY, "Weekly item");
		// 2041-05-08 is a Wednesday.
		expect(new Date(at(5, 8, 9)).getDay()).toBe(3);
		const rule = await admin.client.automationRules.create({
			projectId: WEEKLY,
			name: "Wednesday nudge",
			trigger: { type: "schedule", frequency: "weekly", weekday: 3, hour: 9 },
			actions: [{ type: "add_comment", body: "Weekly check." }],
		});
		// Made on that Wednesday after nine: that week's slot is before it.
		await sql`UPDATE automation_rule SET createdAt = ${at(5, 8, 9, 30)} WHERE id = ${rule.id}`;
		const count = async () => (await commentsOn(id)).length;

		await run(at(5, 8, 10));
		expect(await count()).toBe(0);
		await run(at(5, 13, 23));
		expect(await count()).toBe(0);
		await run(at(5, 15, 8, 59));
		expect(await count()).toBe(0);
		await run(at(5, 15, 9));
		expect(await count()).toBe(1);
		await run(at(5, 16, 9));
		expect(await count()).toBe(1);
		// Three weeks down: one run when it's back, not three.
		await run(at(6, 6, 12));
		expect(await count()).toBe(2);
	});

	test("a due-date rule fires once per item per due date, at its hour", async () => {
		const id = await newItem(DUE, "Due soon", ana.id);
		const undated = await newItem(DUE, "No due date", ana.id);
		await admin.client.issue.update({ id, dueDate: "2041-07-10" });
		await settle();
		const rule = await admin.client.automationRules.create({
			projectId: DUE,
			name: "Two days ahead",
			trigger: { type: "due_date", days: 2, when: "before", hour: 9 },
			actions: [{ type: "add_comment", body: "Due in two days." }],
		});
		const count = async () => (await commentsOn(id)).length;

		await run(at(7, 7, 12));
		expect(await count()).toBe(0);
		await run(at(7, 8, 8));
		expect(await count()).toBe(0);
		await run(at(7, 8, 9));
		expect(await count()).toBe(1);
		await run(at(7, 8, 15));
		await run(at(7, 9, 9));
		await run(at(7, 12, 9));
		expect(await count()).toBe(1);
		expect(await commentsOn(undated)).toEqual([]);

		// A new due date is a new chance to fire, and only once again.
		await admin.client.issue.update({ id, dueDate: "2041-07-20" });
		await settle();
		await run(at(7, 17, 9));
		expect(await count()).toBe(1);
		await run(at(7, 18, 9));
		await run(at(7, 19, 9));
		expect(await count()).toBe(2);
		expect(await runsOf(rule.id)).toHaveLength(2);

		const after = await admin.client.automationRules.create({
			projectId: DUE,
			name: "A day late",
			trigger: { type: "due_date", days: 1, when: "after", hour: 0 },
			actions: [{ type: "add_comment", body: "A day overdue." }],
		});
		await run(at(7, 20, 23));
		expect(await runsOf(after.id)).toHaveLength(0);
		await run(at(7, 21, 0));
		await run(at(7, 22, 0));
		expect(await runsOf(after.id)).toHaveLength(1);
	});
});

describe("notify and send to webhook", () => {
	test("notify follows each person's preferences and reaches the reporter, watchers or a named member", async () => {
		const id = await newItem(NOTIFY, "Tell people", ana.id);
		await sql`DELETE FROM notification WHERE issueId = ${id}`;
		await ben.client.auth.updateNotificationPreferences({
			automation: { inbox: false },
		});
		const rule = await admin.client.automationRules.create({
			projectId: NOTIFY,
			name: "Heads up",
			trigger: { type: "schedule", frequency: "daily", hour: 9 },
			actions: [
				{ type: "notify", to: "user", userId: ben.id },
				{ type: "notify", to: "user", userId: ana.id },
			],
		});

		await run(at(8, 1, 9));
		expect(await inboxOf(ben.id, id)).toEqual([]);
		expect(await inboxOf(ana.id, id)).toEqual([
			{ type: "automation", actorLogin: "Automation: Heads up", readAt: null },
		]);
		expect((await runsOf(rule.id))[0]?.outcome).toBe("success");

		await ben.client.auth.updateNotificationPreferences({
			automation: { inbox: true },
		});
		await admin.client.automationRules.update({
			id: rule.id,
			actions: [{ type: "notify", to: "reporter" }],
		});
		// The reporter made the item, and nobody hears about their own changes,
		// but a rule isn't them.
		await run(at(8, 2, 9));
		expect(await inboxOf(admin.id, id)).toEqual([
			{ type: "automation", actorLogin: "Automation: Heads up", readAt: null },
		]);

		// Watchers: the assignee watches the item, and so does ben once he says so.
		await sql`
			INSERT OR IGNORE INTO issue_watcher (issueId, userId, createdAt)
			VALUES (${id}, ${ben.id}, ${Date.now()})
		`;
		await sql`DELETE FROM notification WHERE issueId = ${id}`;
		await admin.client.automationRules.update({
			id: rule.id,
			actions: [{ type: "notify", to: "watchers" }],
		});
		await run(at(8, 3, 9));
		expect((await inboxOf(ana.id, id)).map((row) => row.type)).toEqual([
			"automation",
		]);
		expect((await inboxOf(ben.id, id)).map((row) => row.type)).toEqual([
			"automation",
		]);
	});

	test("a rule can't notify someone outside the project or send to another project's webhook", async () => {
		const outsider = await createUser("outsider");
		await expect(
			admin.client.automationRules.create({
				projectId: NOTIFY,
				name: "Nope",
				trigger: { type: "schedule", frequency: "daily", hour: 9 },
				actions: [{ type: "notify", to: "user", userId: outsider.id }],
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		const elsewhere = { id: crypto.randomUUID() };
		await sql`INSERT INTO webhook ${sql({
			id: elsewhere.id,
			workspaceId: WORKSPACE,
			projectId: STALE,
			url: "https://hooks.example.test/elsewhere",
			events: JSON.stringify(["issue.created"]),
			secret: "whsec_elsewhere",
			active: 1,
			format: "json",
			appUrl: null,
			createdBy: admin.id,
			createdAt: Date.now(),
		})}`;
		await expect(
			admin.client.automationRules.create({
				projectId: NOTIFY,
				name: "Nope",
				trigger: { type: "schedule", frequency: "daily", hour: 9 },
				actions: [{ type: "send_webhook", webhookId: elsewhere.id }],
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	test("a rule whose sub-item state, named member or webhook is gone shows as broken", async () => {
		const gone = await admin.client.state.create({
			projectId: NOTIFY,
			name: "Gone soon",
			color: "#8b5cf6",
			group: "started",
		});
		const leaver = await createUser("leaver");
		await addMember(NOTIFY, leaver.id, "member");
		const webhook = { id: crypto.randomUUID() };
		await sql`INSERT INTO webhook ${sql({
			id: webhook.id,
			workspaceId: WORKSPACE,
			projectId: NOTIFY,
			url: "https://hooks.example.test/broken-rule",
			events: JSON.stringify(["issue.created"]),
			secret: "whsec_broken_rule",
			active: 1,
			format: "json",
			appUrl: null,
			createdBy: admin.id,
			createdAt: Date.now(),
		})}`;
		const rule = await admin.client.automationRules.create({
			projectId: NOTIFY,
			name: "Breaks later",
			trigger: { type: "sub_item_state_changed", toStateId: gone.id },
			actions: [
				{ type: "notify", to: "user", userId: leaver.id },
				{ type: "send_webhook", webhookId: webhook.id },
			],
		});
		const problemsOf = async () =>
			(await admin.client.automationRules.find({ projectId: NOTIFY })).find(
				(found) => found.id === rule.id,
			)?.problems;
		expect(await problemsOf()).toEqual([]);

		await admin.client.state.delete({
			id: gone.id,
			moveToStateId: todo[NOTIFY] as string,
		});
		await sql`DELETE FROM auth_space_member WHERE spaceId = ${NOTIFY} AND userId = ${leaver.id}`;
		await admin.client.webhooks.delete({ webhookId: webhook.id });

		expect(await problemsOf()).toEqual([
			"The state it waits for sub-items to enter was deleted.",
			`${leaver.displayName} isn't a project member any more.`,
			"The webhook it sends items to was deleted.",
		]);
		await admin.client.automationRules.delete({ id: rule.id });
	});

	test("send to webhook queues a signed delivery naming the rule, whatever events the webhook is set to", async () => {
		const id = await newItem(NOTIFY, "Send me");
		const received: { headers: Headers; body: string }[] = [];
		const listener = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			async fetch(request) {
				received.push({ headers: request.headers, body: await request.text() });
				return new Response("ok");
			},
		});
		process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
		try {
			const webhook = await admin.client.webhooks.create({
				workspaceId: WORKSPACE,
				projectId: NOTIFY,
				url: `http://127.0.0.1:${listener.port}/hook`,
				events: ["issue.deleted"],
			});
			const rule = await admin.client.automationRules.create({
				projectId: NOTIFY,
				name: "Forward",
				trigger: { type: "schedule", frequency: "daily", hour: 9 },
				conditions: { query: "Send me" },
				actions: [{ type: "send_webhook", webhookId: webhook.id }],
			});

			await run(at(9, 1, 9));
			const deadline = Date.now() + 5000;
			while (received.length === 0 && Date.now() < deadline) {
				await Bun.sleep(20);
			}
			expect(received).toHaveLength(1);
			const delivery = received[0] as { headers: Headers; body: string };
			expect(delivery.headers.get("x-smelp-event")).toBe("automation.rule_ran");
			const body = JSON.parse(delivery.body);
			expect(body).toMatchObject({
				type: "automation.rule_ran",
				workspaceId: WORKSPACE,
				projectId: NOTIFY,
				actorId: null,
				entityId: id,
				payload: {
					title: "Send me",
					automation: { ruleId: rule.id, ruleName: "Forward" },
				},
			});

			await sql`UPDATE webhook SET active = 0 WHERE id = ${webhook.id}`;
			await run(at(9, 2, 9));
			const runs = await runsOf(rule.id);
			expect(runs.map((r) => r.outcome).sort()).toEqual(["error", "success"]);
		} finally {
			delete process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES;
			listener.stop(true);
		}
	});
});
