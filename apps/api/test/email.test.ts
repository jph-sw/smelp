import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setSystemTime,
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
const { latestSendTime, sendDueDigests } = await import(
	"../src/lib/email-digest"
);
const { sendDueReminders } = await import("../src/lib/due-reminders");
const { sendDueSavedSearches } = await import(
	"../src/lib/saved-search-subscriptions"
);

const sql = new DB().sqlite;
const auth = new Auth();

// A small real SMTP server, so these tests cover what actually goes over the wire.
type Message = { from: string; to: string[]; raw: string; text: string };
const received: Message[] = [];
let failNextData = false;

const decode = (raw: string) =>
	raw
		.replace(/=\r?\n/g, "")
		.replace(/=([0-9A-F]{2})/g, (_, hex) =>
			String.fromCharCode(Number.parseInt(hex, 16)),
		);

type State = { buffer: string; inData: boolean; from: string; to: string[] };
const smtp = Bun.listen<State>({
	hostname: "127.0.0.1",
	port: 0,
	socket: {
		open(socket) {
			socket.data = { buffer: "", inData: false, from: "", to: [] };
			socket.write("220 test ESMTP\r\n");
		},
		data(socket, chunk) {
			const state = socket.data;
			state.buffer += chunk.toString();
			while (true) {
				if (state.inData) {
					const end = state.buffer.indexOf("\r\n.\r\n");
					if (end === -1) return;
					const raw = state.buffer.slice(0, end);
					state.buffer = state.buffer.slice(end + 5);
					state.inData = false;
					if (failNextData) {
						failNextData = false;
						socket.write("554 rejected\r\n");
						continue;
					}
					received.push({
						from: state.from,
						to: state.to,
						raw,
						text: decode(raw),
					});
					state.to = [];
					socket.write("250 ok\r\n");
					continue;
				}
				const lineEnd = state.buffer.indexOf("\r\n");
				if (lineEnd === -1) return;
				const line = state.buffer.slice(0, lineEnd);
				state.buffer = state.buffer.slice(lineEnd + 2);
				const verb = line.slice(0, 4).toUpperCase();
				if (verb === "EHLO" || verb === "HELO") socket.write("250 test\r\n");
				else if (verb === "MAIL") {
					state.from = line;
					socket.write("250 ok\r\n");
				} else if (verb === "RCPT") {
					state.to.push(line);
					socket.write("250 ok\r\n");
				} else if (verb === "DATA") {
					state.inData = true;
					socket.write("354 go\r\n");
				} else if (verb === "STAR") {
					// Like a real server without TLS support.
					socket.write("502 not supported\r\n");
				} else if (verb === "QUIT") {
					socket.write("221 bye\r\n");
					socket.end();
				} else socket.write("250 ok\r\n");
			}
		},
	},
});

const MAIL_ENV = [
	"SMTP_HOST",
	"SMTP_PORT",
	"SMTP_FROM",
	"SMTP_USER",
	"SMTP_PASSWORD",
	"SMTP_SECURE",
	"SMTP_REQUIRE_TLS",
	"APP_URL",
] as const;
const clearMailEnv = () => {
	for (const name of MAIL_ENV) delete process.env[name];
};
const turnMailOn = () => {
	process.env.SMTP_HOST = "127.0.0.1";
	process.env.SMTP_PORT = String(smtp.port);
	process.env.SMTP_FROM = "smelp <smelp@example.test>";
	process.env.SMTP_REQUIRE_TLS = "false";
	process.env.APP_URL = "https://smelp.example.test/";
};

let counter = 0;
const nextIp = () => {
	counter += 1;
	return `198.18.3.${counter % 250}`;
};
async function createUser(role?: "admin") {
	counter += 1;
	const email = `mail-${counter}@example.test`;
	const { session, user } = await auth.signUp(
		email,
		`Mail ${counter}`,
		`mail-${counter}`,
		"correct-horse-battery",
	);
	if (role)
		await sql`UPDATE auth_user SET role = ${role} WHERE id = ${user.id}`;
	return {
		id: user.id,
		email,
		displayName: user.displayName,
		client: createRouterClient(router, {
			context: {
				headers: new Headers({
					cookie: `auth_session=${session.authSessionToken}`,
				}),
				ip: nextIp(),
			},
		}),
	};
}
const publicClient = (ip = nextIp(), host = "smelp.example.test") =>
	createRouterClient(router, {
		context: { headers: new Headers({ host }), ip },
	});

const waitForMail = async (count: number) => {
	for (let i = 0; i < 100 && received.length < count; i += 1) {
		await Bun.sleep(20);
	}
	expect(received.length).toBe(count);
};
const linkIn = (message: Message | undefined, path: string) => {
	const match = message?.text.match(
		new RegExp(`https://smelp\\.example\\.test/${path}/([A-Za-z0-9_-]+)`),
	);
	if (!match?.[1]) throw new Error(`No ${path} link in email`);
	return match[1];
};

beforeAll(clearMailEnv);
beforeEach(() => {
	received.length = 0;
	failNextData = false;
	turnMailOn();
});
afterEach(clearMailEnv);
afterAll(() => smtp.stop(true));

describe("with email off", () => {
	beforeEach(clearMailEnv);

	test("invites still work and nothing is sent", async () => {
		const admin = await createUser();
		const { id: workspaceId } = await admin.client.workspace.create({
			name: `Off ${counter}`,
		});
		const invite = await admin.client.workspaceInvites.create({
			workspaceId,
			email: "someone@example.test",
			role: "member",
		});
		expect(invite.emailDelivery).toBe("none");
		expect(invite.token).toBeTruthy();
		expect(received.length).toBe(0);
	});

	test("reset links still work and nothing is sent", async () => {
		const admin = await createUser("admin");
		const user = await createUser();
		const reset = await admin.client.instance.createPasswordReset({
			userId: user.id,
		});
		expect(reset.emailDelivery).toBe("none");
		expect(reset.token).toBeTruthy();
	});

	test("the status says so", async () => {
		expect((await publicClient().instance.status()).emailEnabled).toBe(false);
	});

	test("self-service reset and test email explain why they can't run", async () => {
		const admin = await createUser("admin");
		expect(
			publicClient().auth.requestPasswordReset({ email: admin.email }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(admin.client.instance.sendTestEmail()).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
	});

	test("any one missing setting keeps it off", async () => {
		for (const missing of ["SMTP_HOST", "SMTP_FROM", "APP_URL"] as const) {
			turnMailOn();
			delete process.env[missing];
			expect((await publicClient().instance.status()).emailEnabled).toBe(false);
		}
	});
});

describe("invite emails", () => {
	const setup = async () => {
		const admin = await createUser();
		const { id: workspaceId } = await admin.client.workspace.create({
			name: `Crew ${counter}`,
		});
		return { admin, workspaceId };
	};

	test("sends a working link to the invited address", async () => {
		const { admin, workspaceId } = await setup();
		const invite = await admin.client.workspaceInvites.create({
			workspaceId,
			email: "New.Person@Example.test",
			role: "member",
		});
		expect(invite.emailDelivery).toBe("sent");
		await waitForMail(1);

		const message = received[0];
		expect(message?.to[0]).toContain("new.person@example.test");
		expect(message?.text).toContain(admin.displayName);
		expect(message?.text).toContain("expires in 7 days");

		const token = linkIn(message, "invite");
		expect(token).toBe(invite.token);
		const preview = await publicClient().workspaceInvites.preview({ token });
		expect(preview).toBeTruthy();
	});

	test("no address means no email", async () => {
		const { admin, workspaceId } = await setup();
		const invite = await admin.client.workspaceInvites.create({
			workspaceId,
			role: "member",
		});
		expect(invite.emailDelivery).toBe("none");
		expect(received.length).toBe(0);
	});

	test("a rejected email keeps the invite and its link", async () => {
		const { admin, workspaceId } = await setup();
		failNextData = true;
		const invite = await admin.client.workspaceInvites.create({
			workspaceId,
			email: "bounce@example.test",
			role: "member",
		});
		expect(invite.emailDelivery).toBe("failed");
		const preview = await publicClient().workspaceInvites.preview({
			token: invite.token,
		});
		expect(preview).toBeTruthy();
	});

	test("an unreachable mail server keeps the invite and its link", async () => {
		const { admin, workspaceId } = await setup();
		process.env.SMTP_PORT = "1";
		const invite = await admin.client.workspaceInvites.create({
			workspaceId,
			email: "nowhere@example.test",
			role: "member",
		});
		expect(invite.emailDelivery).toBe("failed");
		expect(invite.token).toBeTruthy();
	});

	test("a workspace name can't add headers or recipients", async () => {
		const { admin, workspaceId } = await setup();
		await sql`UPDATE workspace SET name = ${"Crew\r\nBcc: victim@example.test"} WHERE id = ${workspaceId}`;
		await admin.client.workspaceInvites.create({
			workspaceId,
			email: "only@example.test",
			role: "member",
		});
		await waitForMail(1);
		expect(received[0]?.to.length).toBe(1);
		// Nothing, headers or body, starts a new line with the injected text.
		expect(received[0]?.raw).not.toMatch(/^Bcc:/im);
		expect(received[0]?.text).toContain(
			"Crew Bcc: victim@example.test workspace",
		);
	});

	test("won't send over an unencrypted connection unless allowed", async () => {
		const { admin, workspaceId } = await setup();
		delete process.env.SMTP_REQUIRE_TLS;
		const invite = await admin.client.workspaceInvites.create({
			workspaceId,
			email: "plain@example.test",
			role: "member",
		});
		expect(invite.emailDelivery).toBe("failed");
		expect(received.length).toBe(0);
	});

	test("stops after 30 emails an hour, while still creating invites", async () => {
		const { admin, workspaceId } = await setup();
		const results = [];
		for (let i = 0; i < 31; i += 1) {
			const invite = await admin.client.workspaceInvites.create({
				workspaceId,
				email: `flood-${i}@example.test`,
				role: "guest",
			});
			results.push(invite.emailDelivery);
		}
		expect(results.filter((r) => r === "sent").length).toBe(30);
		expect(results.at(-1)).toBe("failed");
		expect(received.length).toBe(30);
	});
});

describe("password reset emails", () => {
	test("an instance admin's reset is emailed to the user", async () => {
		const admin = await createUser("admin");
		const user = await createUser();
		const reset = await admin.client.instance.createPasswordReset({
			userId: user.id,
		});
		expect(reset.emailDelivery).toBe("sent");
		await waitForMail(1);
		expect(received[0]?.to[0]).toContain(user.email);
		expect(linkIn(received[0], "reset-password")).toBe(reset.token);
	});

	test("forgot password: the emailed link really resets it", async () => {
		const user = await createUser();
		await publicClient().auth.requestPasswordReset({
			email: `  ${user.email.toUpperCase()} `,
		});
		await waitForMail(1);
		const token = linkIn(received[0], "reset-password");

		await publicClient().auth.resetPassword({
			token,
			newPassword: "a-brand-new-password",
		});
		expect(await auth.signIn(user.email, "a-brand-new-password")).toBeTruthy();
	});

	test("links use APP_URL, not the address in the request", async () => {
		const user = await createUser();
		await publicClient(nextIp(), "evil.example.test").auth.requestPasswordReset(
			{ email: user.email },
		);
		await waitForMail(1);
		expect(received[0]?.text).not.toContain("evil.example.test");
		expect(linkIn(received[0], "reset-password")).toBeTruthy();
	});

	test("the answer doesn't reveal whether an account exists", async () => {
		const client = publicClient();
		const user = await createUser();
		const known = await client.auth.requestPasswordReset({ email: user.email });
		const unknown = await client.auth.requestPasswordReset({
			email: "nobody-here@example.test",
		});
		expect(unknown).toEqual(known);
		await waitForMail(1);
		await Bun.sleep(50);
		expect(received.length).toBe(1);
		expect(received[0]?.to[0]).toContain(user.email);
	});

	test("an address gets at most 3 emails an hour, without saying so", async () => {
		const user = await createUser();
		for (let i = 0; i < 5; i += 1) {
			await publicClient().auth.requestPasswordReset({ email: user.email });
		}
		await waitForMail(3);
		await Bun.sleep(100);
		expect(received.length).toBe(3);
	});

	test("one address making many requests gets rate limited", async () => {
		const client = publicClient("198.18.9.9");
		const results = await Promise.allSettled(
			Array.from({ length: 11 }, (_, i) =>
				client.auth.requestPasswordReset({
					email: `limited-${i}@example.test`,
				}),
			),
		);
		expect(results.filter((r) => r.status === "rejected").length).toBe(1);
	});

	test("only the newest requested link works", async () => {
		const user = await createUser();
		await publicClient().auth.requestPasswordReset({ email: user.email });
		await waitForMail(1);
		await publicClient().auth.requestPasswordReset({ email: user.email });
		await waitForMail(2);
		const [first, second] = [
			linkIn(received[0], "reset-password"),
			linkIn(received[1], "reset-password"),
		];
		expect(
			publicClient().auth.previewPasswordReset({ token: first }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(
			await publicClient().auth.previewPasswordReset({ token: second }),
		).toEqual({ email: user.email });
	});
});

describe("test email", () => {
	test("goes to the instance admin", async () => {
		const admin = await createUser("admin");
		expect(await admin.client.instance.sendTestEmail()).toEqual({
			to: admin.email,
		});
		await waitForMail(1);
		expect(received[0]?.to[0]).toContain(admin.email);
	});

	test("reports why it failed", async () => {
		const admin = await createUser("admin");
		process.env.SMTP_PORT = "1";
		await expect(admin.client.instance.sendTestEmail()).rejects.toThrow(
			"Couldn't send",
		);
	});

	test("is only for instance admins", async () => {
		const user = await createUser();
		expect(user.client.instance.sendTestEmail()).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expect(publicClient().instance.sendTestEmail()).rejects.toMatchObject({
			code: "UNAUTHORIZED",
		});
	});
});

describe("notification emails", () => {
	const setup = async (wantsEmail: boolean) => {
		const owner = await createUser();
		const person = await createUser();
		const workspaceId = `notify_mail_${counter}`;
		const projectId = `NM${counter}`;
		await owner.client.workspace.create({ name: `Notify mail ${counter}` });
		await owner.client.project.create({
			id: projectId,
			name: "Notify",
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId,
		});
		for (const spaceId of [workspaceId, projectId]) {
			await sql`INSERT INTO auth_space_member ${sql({
				id: crypto.randomUUID(),
				spaceId,
				userId: person.id,
				role: "member",
				createdAt: Date.now(),
			})}`;
		}
		const states = await owner.client.states.find({ projectId });
		const state = states[0];
		if (wantsEmail) {
			await person.client.auth.updateNotificationPreferences({
				mention: { email: true },
				assigned: { email: true },
				comment: { email: true },
				status_changed: { email: true },
			});
		}
		const create = (title = "Mail me", assignee?: string) =>
			owner.client.issue.create({
				title,
				description: "",
				state: state?.id ?? "",
				workspaceId,
				projectId,
				assignee,
			});
		const assign = (title?: string) => create(title, person.id);
		const move = (issueId: string) =>
			owner.client.issue.update({
				id: issueId,
				state: states[states.length - 1]?.id ?? "",
			});
		// What a forge webhook's state rule emits: no smelp actor, only the login.
		const moveFromForge = (issue: { id: string; title: string }) =>
			eventBus.emit({
				type: "issue.status_changed",
				entityId: issue.id,
				workspaceId,
				actorId: null,
				payload: {
					projectId,
					title: issue.title,
					field: "status",
					oldValue: state?.id ?? "",
					newValue: states[states.length - 1]?.id ?? "",
					oldName: state?.name ?? null,
					newName: states[states.length - 1]?.name ?? null,
					provider: "github",
					githubLogin: "octocat",
				},
			});
		return {
			owner,
			person,
			workspaceId,
			projectId,
			create,
			assign,
			move,
			moveFromForge,
		};
	};

	test("nothing is sent unless the person turned it on", async () => {
		const { assign } = await setup(false);
		await assign();
		await notificationsIdle();
		expect(received.length).toBe(0);
	});

	test("only the kinds of notification the person chose arrive by email", async () => {
		const { owner, person, workspaceId, assign, move } = await setup(true);
		await person.client.auth.updateNotificationPreferences({
			status_changed: { email: false },
		});
		const issue = await assign();
		await waitForMail(1);
		await person.client.notifications.markReadForIssue({ issueId: issue.id });

		await move(issue.id);
		await notificationsIdle();
		expect(received.length).toBe(1);
		const [moved] = (await person.client.notifications.find({ workspaceId }))
			.notifications;
		expect(moved?.type).toBe("status_changed");

		await owner.client.comments.create({
			issueId: issue.id,
			body: `Look @[${person.displayName}](user:${person.id})`,
		});
		await waitForMail(2);
		expect(received[1]?.text).toContain("mentioned you");
	});

	test("sends a link to the item when it is on", async () => {
		const { person, workspaceId, assign } = await setup(true);
		const issue = await assign();
		await waitForMail(1);
		expect(received[0]?.to[0]).toContain(person.email);
		expect(received[0]?.text).toContain("assigned you");
		expect(received[0]?.text?.split(/\r?\n/)).toContain(
			`https://smelp.example.test/${workspaceId}/browse/${issue.id}`,
		);
	});

	test("a state rule's email names the forge user who moved the item", async () => {
		const { person, workspaceId, assign, moveFromForge } = await setup(true);
		const issue = await assign("Merged elsewhere");
		await waitForMail(1);
		await person.client.notifications.markReadForIssue({ issueId: issue.id });

		moveFromForge(issue);
		await waitForMail(2);
		expect(received[1]?.text).toContain(
			'octocat changed the state of "Merged elsewhere"',
		);
		expect(received[1]?.text).not.toContain("Someone");
		const [moved] = (await person.client.notifications.find({ workspaceId }))
			.notifications;
		expect(moved).toMatchObject({ actorId: null, actorName: "octocat" });
	});

	test("a comment's email links to that comment", async () => {
		const { owner, person, workspaceId, create } = await setup(true);
		const issue = await create("Linked", person.id);
		await waitForMail(1);
		const comment = await owner.client.comments.create({
			issueId: issue.id,
			body: "Look here",
		});
		await waitForMail(2);
		expect(received[1]?.text?.split(/\r?\n/)).toContain(
			`https://smelp.example.test/${workspaceId}/browse/${issue.id}?comment=${comment.id}`,
		);
	});

	test("quotes the comment under a line saying who wrote it", async () => {
		const { owner, person, create } = await setup(true);
		const issue = await create("Quoted", person.id);
		await waitForMail(1);
		await owner.client.comments.create({
			issueId: issue.id,
			body: `Line one\r\nLine two with ${`@[Admin](user:${person.id})`}`,
		});
		await waitForMail(2);
		const text = received[1]?.text ?? "";
		expect(text).toContain(`${owner.displayName} wrote:`);
		expect(text).toContain("> Line one");
		// Each line is quoted, and a mention reads as the real name behind the id.
		expect(text).toContain(`> Line two with @${person.displayName}`);
		expect(text).not.toContain("@Admin");
	});

	test("line breaks in names and titles can't add headers", async () => {
		const { owner, person, assign } = await setup(true);
		await owner.client.auth.updateProfile({
			fullName: "Mallory",
			displayName: `mal-${counter}\r\nBcc: evil@example.test`,
		});
		await assign("Title\r\nBcc: other@example.test");
		await waitForMail(1);
		const raw = received[0]?.raw ?? "";
		const headers = raw.split(/\r?\n\r?\n/)[0] ?? "";
		expect(headers).not.toMatch(/^Bcc:/im);
		const subjects = headers.match(/^Subject:/gim) ?? [];
		expect(subjects).toHaveLength(1);
		expect(received[0]?.to.join()).toContain(person.email);
		expect(received[0]?.to).toHaveLength(1);
	});

	test("a failing mail server doesn't fail the request", async () => {
		const { person, workspaceId, assign } = await setup(true);
		failNextData = true;
		const issue = await assign();
		expect(issue.assignee).toBe(person.id);
		await notificationsIdle();
		expect(received.length).toBe(0);
		// The inbox still has it.
		const { notifications } = await person.client.notifications.find({
			workspaceId,
		});
		expect(notifications).toHaveLength(1);
	});

	test("with email off the inbox still works", async () => {
		const { person, workspaceId, assign } = await setup(true);
		clearMailEnv();
		await assign();
		await notificationsIdle();
		expect(received.length).toBe(0);
		const { count } = await person.client.notifications.countUnread({
			workspaceId,
		});
		expect(count).toBe(1);
	});

	test("sends at most 20 an hour to one person and drops the rest", async () => {
		const { person, workspaceId, assign } = await setup(true);
		for (let i = 0; i < 22; i += 1) await assign(`Burst ${i}`);
		await notificationsIdle();
		expect(received.length).toBe(20);
		const { count } = await person.client.notifications.countUnread({
			workspaceId,
		});
		expect(count).toBe(22);
	});

	describe("digests", () => {
		const at = (iso: string) => {
			const time = new Date(iso).getTime();
			setSystemTime(time);
			return time;
		};
		afterEach(() => setSystemTime());

		const daily = {
			frequency: "daily",
			hour: 9,
			weekday: 1,
			timeZone: "Europe/Berlin",
			mentionsImmediate: true,
		} as const;

		test("a daily digest arrives once, at the chosen hour, listing the day", async () => {
			at("2026-06-01T05:00:00Z");
			const { owner, person, workspaceId, assign, create } = await setup(true);
			await person.client.auth.updateEmailDigest(daily);

			at("2026-06-01T05:30:00Z");
			const first = await assign("First thing");
			at("2026-06-01T06:15:00Z");
			const second = await create("Second thing", person.id);
			await owner.client.comments.create({
				issueId: second.id,
				body: "More on this",
			});
			await notificationsIdle();
			expect(received.length).toBe(0);

			// 08:59 in Berlin (summer time is UTC+2): not yet.
			await sendDueDigests(at("2026-06-01T06:59:00Z"));
			expect(received.length).toBe(0);

			await sendDueDigests(at("2026-06-01T07:00:00Z"));
			expect(received.length).toBe(1);
			const text = received[0]?.text ?? "";
			expect(received[0]?.to[0]).toContain(person.email);
			expect(received[0]?.raw).toMatch(/^Subject: 2 updates in Notify/m);
			expect(text).toContain(`${owner.displayName} assigned you "First thing"`);
			// The comment came after the assignment, and the stronger reason stays.
			expect(text).toContain(
				`${owner.displayName} assigned you "Second thing"`,
			);
			expect(text).toContain(
				`https://smelp.example.test/${workspaceId}/browse/${first.id}`,
			);
			expect(text.indexOf("First thing")).toBeLessThan(
				text.indexOf("Second thing"),
			);

			// Nothing in between, even after a restart runs it again.
			await sendDueDigests(at("2026-06-01T07:00:00Z"));
			await sendDueDigests(at("2026-06-01T12:00:00Z"));
			at("2026-06-01T13:00:00Z");
			await assign("Third thing");
			await notificationsIdle();
			await sendDueDigests(at("2026-06-02T06:59:59Z"));
			expect(received.length).toBe(1);

			await sendDueDigests(at("2026-06-02T07:00:30Z"));
			expect(received.length).toBe(2);
			expect(received[1]?.text).toContain("Third thing");
			expect(received[1]?.text).not.toContain("First thing");

			// A day with nothing new sends nothing.
			await sendDueDigests(at("2026-06-03T07:00:00Z"));
			expect(received.length).toBe(2);
		});

		test("a state rule's move is listed under the forge user", async () => {
			at("2026-06-01T05:00:00Z");
			const { person, create, moveFromForge } = await setup(true);
			await person.client.auth.updateEmailDigest(daily);
			const issue = await create("Merged overnight");
			await person.client.issue.setWatching({
				issueId: issue.id,
				watching: true,
			});
			at("2026-06-01T06:00:00Z");
			moveFromForge(issue);
			await notificationsIdle();
			expect(received.length).toBe(0);

			await sendDueDigests(at("2026-06-01T07:00:00Z"));
			expect(received.length).toBe(1);
			expect(received[0]?.text).toContain(
				'octocat changed the state of "Merged overnight"',
			);
		});

		test("a digest missed while the server was down goes out when it's back", async () => {
			at("2026-06-01T05:00:00Z");
			const { person, assign } = await setup(true);
			await person.client.auth.updateEmailDigest(daily);
			await assign("While down");
			await notificationsIdle();
			await sendDueDigests(at("2026-06-01T10:00:00Z"));
			expect(received.length).toBe(1);
			await sendDueDigests(at("2026-06-01T10:01:00Z"));
			expect(received.length).toBe(1);
		});

		test("a project archived before the digest goes out is left out of it", async () => {
			at("2026-06-01T05:00:00Z");
			const { owner, person, projectId, assign } = await setup(true);
			await person.client.auth.updateEmailDigest(daily);
			await assign("Before the archive");
			await notificationsIdle();
			await owner.client.project.archive({ projectId });

			await sendDueDigests(at("2026-06-01T07:00:00Z"));
			expect(received.length).toBe(0);
		});

		test("mentions still arrive right away unless the person says otherwise", async () => {
			at("2026-06-01T05:00:00Z");
			const { owner, person, create } = await setup(true);
			await person.client.auth.updateEmailDigest(daily);
			const issue = await create("Talked about");
			const mention = () =>
				owner.client.comments.create({
					issueId: issue.id,
					body: `Look @[${person.displayName}](user:${person.id})`,
				});
			await mention();
			await waitForMail(1);
			expect(received[0]?.text).toContain("mentioned you");

			await person.client.auth.updateEmailDigest({
				...daily,
				mentionsImmediate: false,
			});
			await mention();
			await notificationsIdle();
			expect(received.length).toBe(1);
			await sendDueDigests(at("2026-06-01T07:00:00Z"));
			expect(received.length).toBe(2);
			expect(received[1]?.text).toContain("mentioned you");
		});

		test("one email per project, without what was already read", async () => {
			at("2026-06-01T05:00:00Z");
			const one = await setup(true);
			const other = await setup(false);
			// The same person, in a second project of another workspace.
			for (const spaceId of [other.workspaceId, `NM${counter}`]) {
				await sql`INSERT INTO auth_space_member ${sql({
					id: crypto.randomUUID(),
					spaceId,
					userId: one.person.id,
					role: "member",
					createdAt: Date.now(),
				})}`;
			}
			await one.person.client.auth.updateEmailDigest(daily);
			await one.assign("Here");
			const read = await one.assign("Seen already");
			await other.create("There", one.person.id);
			await notificationsIdle();
			await one.person.client.notifications.markReadForIssue({
				issueId: read.id,
			});

			await sendDueDigests(at("2026-06-01T07:00:00Z"));
			expect(received.length).toBe(2);
			const texts = received.map((message) => message.text).join("\n");
			expect(texts).toContain('"Here"');
			expect(texts).toContain('"There"');
			expect(texts).not.toContain("Seen already");
		});

		test("a weekly digest waits for its weekday", async () => {
			// 2026-06-01 is a Monday.
			at("2026-06-01T05:00:00Z");
			const { person, assign } = await setup(true);
			await person.client.auth.updateEmailDigest({
				...daily,
				frequency: "weekly",
				weekday: 3,
				timeZone: "UTC",
			});
			await assign("By Wednesday");
			await notificationsIdle();
			await sendDueDigests(at("2026-06-02T09:00:00Z"));
			expect(received.length).toBe(0);
			await sendDueDigests(at("2026-06-03T09:00:00Z"));
			expect(received.length).toBe(1);
			expect(received[0]?.text).toContain("weekly");
		});

		test("going back to immediately emails each event again", async () => {
			at("2026-06-01T05:00:00Z");
			const { person, assign } = await setup(true);
			await person.client.auth.updateEmailDigest(daily);
			await assign("Held");
			await notificationsIdle();
			expect(
				await person.client.auth.updateEmailDigest({
					...daily,
					frequency: "immediately",
				}),
			).toMatchObject({ frequency: "immediately", timeZone: null });
			await assign("Straight away");
			await waitForMail(1);
			await sendDueDigests(at("2026-06-01T07:00:00Z"));
			expect(received.length).toBe(1);
		});

		test("an unknown time zone is refused", async () => {
			const { person } = await setup(true);
			expect(
				person.client.auth.updateEmailDigest({
					...daily,
					timeZone: "Mars/Olympus",
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		});

		test("send times follow the person's time zone", () => {
			const now = new Date("2026-01-15T12:00:00Z").getTime();
			const send = (timeZone: string, hour: number) =>
				new Date(
					latestSendTime(now, {
						frequency: "daily",
						hour,
						weekday: 1,
						timeZone,
					}),
				).toISOString();
			expect(send("Europe/Berlin", 9)).toBe("2026-01-15T08:00:00.000Z");
			expect(send("Asia/Kolkata", 9)).toBe("2026-01-15T03:30:00.000Z");
			expect(send("America/New_York", 9)).toBe("2026-01-14T14:00:00.000Z");
			expect(
				new Date(
					latestSendTime(now, {
						frequency: "weekly",
						hour: 9,
						weekday: 1,
						timeZone: "UTC",
					}),
				).toISOString(),
			).toBe("2026-01-12T09:00:00.000Z");
		});
	});
});

describe("due date reminders", () => {
	const setup = async () => {
		const owner = await createUser();
		const person = await createUser();
		const workspaceId = `due_mail_${counter}`;
		const projectId = `DM${counter}`;
		await owner.client.workspace.create({ name: `Due mail ${counter}` });
		await owner.client.project.create({
			id: projectId,
			name: "Due",
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId,
		});
		for (const spaceId of [workspaceId, projectId]) {
			await sql`INSERT INTO auth_space_member ${sql({
				id: crypto.randomUUID(),
				spaceId,
				userId: person.id,
				role: "member",
				createdAt: Date.now(),
			})}`;
		}
		const states = await owner.client.states.find({ projectId });
		const open = states.find((state) => state.group !== "completed");
		const done = states.find((state) => state.group === "completed");
		const due = async (title: string, dueDate: string) => {
			const issue = await owner.client.issue.create({
				title,
				description: "",
				state: open?.id ?? "",
				workspaceId,
				projectId,
				assignee: person.id,
			});
			await owner.client.issue.update({ id: issue.id, dueDate });
			await notificationsIdle();
			return issue;
		};
		const inbox = async () =>
			(await person.client.notifications.find({ workspaceId })).notifications;
		const archive = () => owner.client.project.archive({ projectId });
		return { owner, person, due, inbox, done, archive };
	};
	// In the server's own time zone, like the reminders.
	const localTime = (year: number, month: number, day: number, hour: number) =>
		new Date(year, month - 1, day, hour).getTime();
	const remind = async (now: number) => {
		await sendDueReminders(now);
		await notificationsIdle();
	};

	test("one email the day before an item is due, when the assignee turned it on", async () => {
		const { person, due, inbox } = await setup();
		await person.client.auth.updateNotificationPreferences({
			due_soon: { email: true },
		});
		const issue = await due("Ship the release", "2031-03-11");

		await remind(localTime(2031, 3, 10, 10));
		await waitForMail(1);
		expect(received[0]?.to[0]).toContain(person.email);
		expect(received[0]?.text).toContain('"Ship the release" is due soon');
		expect(received[0]?.text).toContain(`/browse/${issue.id}`);
		const [reminder] = await inbox();
		expect(reminder).toMatchObject({
			type: "due_soon",
			issueId: issue.id,
			actorId: null,
			readAt: null,
		});

		// Once per item per due date, however often the check runs.
		await remind(localTime(2031, 3, 10, 15));
		await remind(localTime(2031, 3, 11, 10));
		expect(received.length).toBe(1);
	});

	test("no email when the assignee left it off, but the inbox still has it", async () => {
		const { due, inbox } = await setup();
		const issue = await due("Quiet deadline", "2032-03-11");
		await remind(localTime(2032, 3, 10, 10));
		expect(received.length).toBe(0);
		expect(
			(await inbox()).map(({ type, issueId }) => ({ type, issueId })),
		).toEqual([{ type: "due_soon", issueId: issue.id }]);
	});

	test("only open items due today or tomorrow, from the morning on", async () => {
		const { owner, person, due, inbox, done } = await setup();
		await person.client.auth.updateNotificationPreferences({
			due_soon: { email: true },
		});
		const today = await due("Due today", "2033-03-10");
		await due("Due later", "2033-03-12");
		await due("Already late", "2033-03-09");
		const finished = await due("Finished", "2033-03-11");
		await owner.client.issue.update({ id: finished.id, state: done?.id ?? "" });

		await remind(localTime(2033, 3, 10, 7));
		expect(received.length).toBe(0);

		await remind(localTime(2033, 3, 10, 9));
		await waitForMail(1);
		expect(received[0]?.text).toContain('"Due today" is due soon');
		expect(
			(await inbox())
				.filter(({ type }) => type === "due_soon")
				.map(({ issueId }) => issueId),
		).toEqual([today.id]);
	});

	test("a moved due date is reminded about again", async () => {
		const { owner, person, due } = await setup();
		await person.client.auth.updateNotificationPreferences({
			due_soon: { email: true },
		});
		const issue = await due("Slipping", "2034-03-11");
		await remind(localTime(2034, 3, 10, 10));
		await waitForMail(1);

		await owner.client.issue.update({ id: issue.id, dueDate: "2034-03-12" });
		await remind(localTime(2034, 3, 11, 10));
		await waitForMail(2);
	});

	test("an archived project's items are not reminded about", async () => {
		const { person, due, inbox, archive } = await setup();
		await person.client.auth.updateNotificationPreferences({
			due_soon: { email: true },
		});
		await due("Shelved", "2035-03-11");
		await archive();

		await remind(localTime(2035, 3, 10, 10));
		expect(received.length).toBe(0);
		expect((await inbox()).filter(({ type }) => type === "due_soon")).toEqual(
			[],
		);
	});
});

test("the status endpoint never exposes mail settings", async () => {
	process.env.SMTP_USER = "login";
	process.env.SMTP_PASSWORD = "hunter2-secret";
	const status = await publicClient().instance.status();
	expect(JSON.stringify(status)).not.toContain("hunter2");
	expect(Object.keys(status).sort()).toEqual([
		"emailEnabled",
		"needsSetup",
		"publicAccess",
		"secureCookies",
		"signupOpen",
	]);
});

describe("report emails", () => {
	const setup = async () => {
		const owner = await createUser();
		const triager = await createUser();
		const reporter = await createUser();
		const workspaceId = `report_mail_${counter}`;
		const projectId = `RM${counter}`;
		await owner.client.workspace.create({ name: `Report mail ${counter}` });
		await owner.client.project.create({
			id: projectId,
			name: "Reported",
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId,
		});
		await owner.client.project.update({ projectId, intake: true });
		const members = [
			[triager.id, "member"],
			[reporter.id, "guest"],
		] as const;
		for (const [userId, role] of members) {
			for (const spaceId of [workspaceId, projectId]) {
				await sql`INSERT INTO auth_space_member ${sql({
					id: crypto.randomUUID(),
					spaceId,
					userId,
					role,
					createdAt: Date.now(),
				})}`;
			}
		}
		await triager.client.auth.updateNotificationPreferences({
			intake_report: { email: true },
		});
		const report = (title: string) =>
			reporter.client.intake.submit({ projectId, title, description: "" });
		return { triager, reporter, workspaceId, projectId, report };
	};

	test("a triager who turned email on gets one that links to the triage queue", async () => {
		const { triager, reporter, workspaceId, projectId, report } = await setup();
		await report("Search forgets my filter");
		await waitForMail(1);
		await notificationsIdle();
		// The owner left email off, and the reporter can't triage.
		expect(received).toHaveLength(1);
		expect(received[0]?.to[0]).toContain(triager.email);
		expect(received[0]?.text).toContain(
			`${reporter.displayName} sent the report "Search forgets my filter"`,
		);
		expect(received[0]?.text?.split(/\r?\n/)).toContain(
			`https://smelp.example.test/${workspaceId}/projects/${projectId}#triage`,
		);
	});

	test("more reports send nothing more until the inbox row is read", async () => {
		const { triager, workspaceId, report } = await setup();
		await report("First");
		await waitForMail(1);
		await report("Second");
		await report("Third");
		await notificationsIdle();
		expect(received).toHaveLength(1);

		const [row] = (await triager.client.notifications.find({ workspaceId }))
			.notifications;
		if (!row) throw new Error("expected a triage notification");
		await triager.client.notifications.markRead({ id: row.id });
		await report("Fourth");
		await waitForMail(2);
		expect(received[1]?.text).toContain('"Fourth"');
	});

	test("goes out right away for someone who gets a digest", async () => {
		const { triager, report } = await setup();
		await triager.client.auth.updateEmailDigest({
			frequency: "daily",
			hour: 9,
			weekday: 1,
			timeZone: "Europe/Berlin",
			mentionsImmediate: false,
		});
		await report("Can't wait for tomorrow");
		await waitForMail(1);
		const held = await sql`
			SELECT 1 FROM email_digest_entry WHERE userId = ${triager.id}
		`;
		expect(held).toEqual([]);
	});
});

describe("saved search emails", () => {
	const at = (iso: string) => {
		const time = new Date(iso).getTime();
		setSystemTime(time);
		return time;
	};
	afterEach(() => setSystemTime());

	const setup = async () => {
		const owner = await createUser();
		const person = await createUser();
		const workspaceId = `search_mail_${counter}`;
		const projectId = `QS${counter}`;
		const privateId = `QP${counter}`;
		await owner.client.workspace.create({ name: `Search mail ${counter}` });
		for (const [id, access] of [
			[projectId, "public"],
			[privateId, "private"],
		] as const) {
			await owner.client.project.create({
				id,
				name: `Searched ${id}`,
				description: "",
				access,
				icon: "AppWindowIcon",
				workspaceId,
			});
		}
		for (const spaceId of [workspaceId, projectId]) {
			await sql`INSERT INTO auth_space_member ${sql({
				id: crypto.randomUUID(),
				spaceId,
				userId: person.id,
				role: "member",
				createdAt: Date.now(),
			})}`;
		}
		const create = async (
			title: string,
			options: { projectId?: string; assignee?: string } = {},
		) => {
			const inProject = options.projectId ?? projectId;
			const [state] = await owner.client.states.find({ projectId: inProject });
			return owner.client.issue.create({
				title,
				description: "",
				state: state?.id ?? "",
				workspaceId,
				projectId: inProject,
				assignee: options.assignee,
			});
		};
		return { owner, person, workspaceId, projectId, privateId, create };
	};

	const weekly = {
		frequency: "weekly",
		// 2026-06-03 is a Wednesday.
		weekday: 3,
		hour: 9,
		timeZone: "Europe/Berlin",
		onlyWithResults: false,
	} as const;

	test("a weekly subscription sends one email at its time, listing the current results", async () => {
		// A Monday.
		at("2026-06-01T05:00:00Z");
		const { owner, person, workspaceId, projectId, create } = await setup();
		const first = await create("Wombatmail first", { assignee: person.id });
		const search = await owner.client.savedSearches.create({
			workspaceId,
			name: "Wombat watch",
			query: "wombatmail",
			shared: true,
		});
		const subscription = await person.client.savedSearches.subscribe({
			id: search.id,
			...weekly,
		});
		expect(subscription).toEqual(weekly);
		const [listed] = await person.client.savedSearches.find({ workspaceId });
		expect(listed?.subscription).toEqual(weekly);

		// Results are read when it goes out, not when subscribing.
		at("2026-06-02T10:00:00Z");
		await create("Wombatmail second");
		await sendDueSavedSearches(at("2026-06-02T12:00:00Z"));
		// 08:59 on Wednesday in Berlin (summer time is UTC+2): not yet.
		await sendDueSavedSearches(at("2026-06-03T06:59:00Z"));
		expect(received.length).toBe(0);

		await sendDueSavedSearches(at("2026-06-03T07:00:00Z"));
		expect(received.length).toBe(1);
		const text = received[0]?.text ?? "";
		const lines = text.split(/\r?\n/);
		expect(received[0]?.to[0]).toContain(person.email);
		expect(received[0]?.raw).toMatch(/^Subject: 2 results for Wombat watch/m);
		expect(text).toContain(
			"Your weekly results for the saved search Wombat watch",
		);
		expect(lines).toContain(`${first.id}  Wombatmail first`);
		expect(text).toContain("Wombatmail second");
		const [state] = await owner.client.states.find({ projectId });
		expect(lines).toContain(
			`${state?.name}, assigned to ${person.displayName}`,
		);
		expect(lines).toContain(`${state?.name}, unassigned`);
		expect(lines).toContain(
			`https://smelp.example.test/${workspaceId}/search?q=wombatmail`,
		);
		expect(lines).toContain(
			`https://smelp.example.test/${workspaceId}/browse/${first.id}`,
		);

		// Nothing more that week, even after a restart runs it again.
		await sendDueSavedSearches(at("2026-06-03T07:00:00Z"));
		await sendDueSavedSearches(at("2026-06-04T07:00:00Z"));
		await sendDueSavedSearches(at("2026-06-10T06:59:00Z"));
		expect(received.length).toBe(1);

		await sendDueSavedSearches(at("2026-06-10T07:00:30Z"));
		expect(received.length).toBe(2);
	});

	test("an empty result sends nothing when only results are wanted, and says so otherwise", async () => {
		at("2026-06-01T05:00:00Z");
		const { owner, person, workspaceId } = await setup();
		const search = await owner.client.savedSearches.create({
			workspaceId,
			name: "Nothing here",
			query: "nomatchanywhere",
			shared: true,
		});
		await person.client.savedSearches.subscribe({
			id: search.id,
			...weekly,
			frequency: "daily",
			onlyWithResults: true,
		});
		await owner.client.savedSearches.subscribe({
			id: search.id,
			...weekly,
			frequency: "daily",
		});

		await sendDueSavedSearches(at("2026-06-01T07:00:00Z"));
		expect(received.length).toBe(1);
		expect(received[0]?.to[0]).toContain(owner.email);
		expect(received[0]?.raw).toMatch(/^Subject: No results for Nothing here/m);
		expect(received[0]?.text).toContain("No work items match it right now.");
	});

	test("a subscriber only gets items in projects they can read", async () => {
		at("2026-06-01T05:00:00Z");
		const { owner, person, workspaceId, privateId, create } = await setup();
		await create("Platypusmail open");
		const secret = await create("Platypusmail secret", {
			projectId: privateId,
		});
		const search = await owner.client.savedSearches.create({
			workspaceId,
			name: "Platypus",
			query: "platypusmail",
			shared: true,
		});
		for (const user of [owner, person]) {
			await user.client.savedSearches.subscribe({
				id: search.id,
				...weekly,
				frequency: "daily",
			});
		}

		await sendDueSavedSearches(at("2026-06-01T07:00:00Z"));
		expect(received.length).toBe(2);
		const to = (user: { email: string }) =>
			received.find((message) => message.to[0]?.includes(user.email))?.text ??
			"";
		expect(to(owner)).toContain(secret.id);
		expect(to(person)).toContain("Platypusmail open");
		expect(to(person)).not.toContain(secret.id);
		expect(to(person)).not.toContain("Platypusmail secret");
	});

	test("unsharing drops other people's subscriptions, and deleting drops all", async () => {
		at("2026-06-01T05:00:00Z");
		const { owner, person, workspaceId } = await setup();
		const search = await owner.client.savedSearches.create({
			workspaceId,
			name: "Echidna",
			query: "echidnamail",
			shared: true,
		});
		for (const user of [owner, person]) {
			await user.client.savedSearches.subscribe({ id: search.id, ...weekly });
		}
		const subscribers = async () =>
			(
				(await sql`
					SELECT userId FROM saved_search_subscription
					WHERE savedSearchId = ${search.id}
				`) as { userId: string }[]
			).map((row) => row.userId);

		await owner.client.savedSearches.update({ id: search.id, shared: false });
		expect(await subscribers()).toEqual([owner.id]);
		// Someone else's personal search can't be subscribed to.
		await expect(
			person.client.savedSearches.subscribe({ id: search.id, ...weekly }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });

		await owner.client.savedSearches.delete({ id: search.id });
		expect(await subscribers()).toEqual([]);
	});

	test("unsubscribing stops the emails, and subscribing needs email set up", async () => {
		at("2026-06-01T05:00:00Z");
		const { owner, workspaceId, create } = await setup();
		await create("Numbatmail");
		const search = await owner.client.savedSearches.create({
			workspaceId,
			name: "Numbat",
			query: "numbatmail",
			shared: false,
		});
		await owner.client.savedSearches.subscribe({
			id: search.id,
			...weekly,
			frequency: "daily",
		});
		await owner.client.savedSearches.unsubscribe({ id: search.id });
		const [listed] = await owner.client.savedSearches.find({ workspaceId });
		expect(listed?.subscription).toBeNull();
		await sendDueSavedSearches(at("2026-06-01T07:00:00Z"));
		expect(received.length).toBe(0);

		clearMailEnv();
		await expect(
			owner.client.savedSearches.subscribe({ id: search.id, ...weekly }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});
});
