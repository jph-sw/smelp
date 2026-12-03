import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");
const { notificationsIdle } = await import("../src/lib/notifications");
const { sendDueReminders } = await import("../src/lib/due-reminders");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "move_tests";
const OTHER_WORKSPACE = "move_elsewhere";
const FROM = "MVA";
const TO = "MVB";
const CLOSED = "MVC";
const ELSEWHERE = "MVX";

const watcherIds = async (issueId: string) =>
	(
		(await sql`
			SELECT userId FROM issue_watcher WHERE issueId = ${issueId}
		`) as { userId: string }[]
	).map((row) => row.userId);

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`move-${name}-${userCount}@example.test`,
		name,
		`move-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.31" },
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

let owner: User;
let member: User;
let fromOnly: User;
let guest: User;
const states: Record<
	string,
	{ id: string; group: string; isDefault: unknown }[]
> = {};

async function createProject(
	user: User,
	workspaceId: string,
	id: string,
	access: "public" | "private" = "public",
) {
	await user.client.project.create({
		id,
		name: `Project ${id}`,
		description: "",
		access,
		icon: "AppWindowIcon",
		workspaceId,
	});
	states[id] = (await user.client.states.find({ projectId: id })).map(
		(state) => ({
			id: state.id,
			group: state.group,
			isDefault: state.isDefault,
		}),
	);
}

const stateIn = (projectId: string, group: string) => {
	const state = states[projectId]?.find((s) => s.group === group);
	if (!state) throw new Error(`No ${group} state in ${projectId}`);
	return state.id;
};

const createItem = (
	title: string,
	extra: Record<string, unknown> = {},
	user: User = member,
	projectId = FROM,
) =>
	user.client.issue.create({
		title,
		description: "",
		state: stateIn(projectId, "unstarted"),
		workspaceId: WORKSPACE,
		projectId,
		...extra,
	});

beforeAll(async () => {
	owner = await createUser("owner");
	member = await createUser("member");
	fromOnly = await createUser("from-only");
	guest = await createUser("guest");

	await owner.client.workspace.create({ name: "Move tests" });
	await owner.client.workspace.create({ name: "Move elsewhere" });
	await createProject(owner, WORKSPACE, FROM);
	await createProject(owner, WORKSPACE, TO);
	await createProject(owner, WORKSPACE, CLOSED);
	await createProject(owner, OTHER_WORKSPACE, ELSEWHERE);
	for (const user of [member, fromOnly, guest]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(FROM, member.id, "member");
	await addMember(TO, member.id, "member");
	await addMember(CLOSED, member.id, "member");
	await addMember(FROM, fromOnly.id, "member");
	await addMember(TO, fromOnly.id, "guest");
	await addMember(FROM, guest.id, "guest");
	await addMember(TO, guest.id, "member");
});

describe("moving a work item to another project", () => {
	test("gives it a new key and keeps its comments, history, links and relations", async () => {
		const parent = await createItem("The parent");
		const item = await createItem("Ship the flux capacitor", {
			description: "Needs **plutonium**.",
			parentId: parent.id,
			state: stateIn(FROM, "started"),
			assignee: member.id,
			estimate: 3,
		});
		const child = await createItem("A sub-item", { parentId: item.id });
		const blocker = await createItem("A blocker");
		await member.client.comments.create({
			issueId: item.id,
			body: "Remember the gigawatts",
		});
		await member.client.links.create({
			issueId: item.id,
			url: "https://example.test/spec",
			title: "Spec",
		});
		await member.client.issueRelations.add({
			issueId: blocker.id,
			relatedId: item.id,
			kind: "blocks",
		});
		const kept = await owner.client.labels.create({
			projectId: FROM,
			name: "Backend",
			color: "#112233",
		});
		const dropped = await owner.client.labels.create({
			projectId: FROM,
			name: "Only here",
			color: "#112233",
		});
		const theirs = await owner.client.labels.create({
			projectId: TO,
			name: "backend",
			color: "#445566",
		});
		await member.client.issue.setLabels({
			id: item.id,
			labelIds: [kept.id, dropped.id],
		});
		const cycle = await owner.client.cycles.create({
			projectId: FROM,
			name: "Sprint",
			startDate: "2026-01-01",
			endDate: "2026-01-14",
		});
		const module = await owner.client.modules.create({
			projectId: FROM,
			name: "Engine",
		});
		await member.client.issue.update({
			id: item.id,
			cycleId: cycle.id,
			moduleId: module.id,
		});
		await eventBus.drain();

		const [counter] = (await sql`
			SELECT lastNumber FROM project_counter WHERE projectId = ${TO}
		`) as { lastNumber: number }[];
		const moved = await member.client.issue.move({
			id: item.id,
			projectId: TO,
		});
		await eventBus.drain();

		expect(moved).toMatchObject({
			id: `${TO}-${(counter?.lastNumber ?? 0) + 1}`,
			projectId: TO,
			title: "Ship the flux capacitor",
			description: "Needs **plutonium**.",
			state: stateIn(TO, "started"),
			assignee: member.id,
			estimate: 3,
			parentId: null,
			cycleId: null,
			moduleId: null,
			labelIds: [theirs.id],
		});
		expect(await sql`SELECT id FROM issue WHERE id = ${item.id}`).toHaveLength(
			0,
		);

		const comments = await member.client.comments.find({ issueId: moved.id });
		expect(comments.items.map((comment) => comment.body)).toEqual([
			"Remember the gigawatts",
		]);
		const links = await member.client.links.find({ issueId: moved.id });
		expect(links.map((link) => link.title)).toEqual(["Spec"]);
		const relations = await member.client.issueRelations.find({
			issueId: blocker.id,
		});
		expect(relations.map((relation) => relation.issue.id)).toEqual([moved.id]);

		const activity = await member.client.activity.findForIssue({
			issueId: moved.id,
		});
		expect(activity[0]?.action).toBe("created");
		expect(activity.at(-1)).toMatchObject({
			action: "issue.moved",
			oldValue: item.id,
			newValue: moved.id,
		});
		expect(await watcherIds(moved.id)).toContain(member.id);

		// Its sub-item stays behind, at the top level.
		expect(
			(await member.client.issue.find({ issueId: child.id })).parentId,
		).toBe(null);
		const childLog = await member.client.activity.findForIssue({
			issueId: child.id,
		});
		expect(childLog.at(-1)).toMatchObject({
			field: "parent",
			oldValue: item.id,
			newValue: null,
		});
	});

	test("the old key finds the item at its new key", async () => {
		const item = await createItem("Find me by my old key");
		const moved = await member.client.issue.move({
			id: item.id,
			projectId: TO,
		});

		const found = await member.client.issue.find({ issueId: item.id });
		expect(found.id).toBe(moved.id);
		expect(found.projectId).toBe(TO);

		const links = await member.client.issues.resolveKeys({
			keys: [item.id, moved.id],
		});
		expect(links).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: item.id, title: item.title }),
				expect.objectContaining({ id: moved.id, title: item.title }),
			]),
		);

		const byOldKey = await member.client.issues.search({
			workspaceId: WORKSPACE,
			query: item.id,
		});
		expect(byOldKey[0]?.id).toBe(moved.id);
	});

	test("stays searchable by its title, description and comments", async () => {
		const item = await createItem("Quixotic windmill", {
			description: "About a zeppelin",
		});
		await member.client.comments.create({
			issueId: item.id,
			body: "Mention the xylophone",
		});
		const moved = await member.client.issue.move({
			id: item.id,
			projectId: TO,
		});

		for (const query of ["quixotic", "zeppelin", "xylophone"]) {
			const hits = await member.client.issues.search({
				workspaceId: WORKSPACE,
				query,
			});
			expect(hits.map((hit) => hit.id)).toEqual([moved.id]);
		}
		const rows = (await sql`
			SELECT issueId FROM issue_search_row WHERE issueId IN (${item.id}, ${moved.id})
		`) as { issueId: string }[];
		expect(rows.map((row) => row.issueId)).toEqual([moved.id]);
	});

	test("moving again keeps every old key leading to it", async () => {
		const item = await createItem("Twice moved");
		const second = await member.client.issue.move({
			id: item.id,
			projectId: TO,
		});
		const third = await member.client.issue.move({
			id: second.id,
			projectId: CLOSED,
		});
		expect((await member.client.issue.find({ issueId: item.id })).id).toBe(
			third.id,
		);
		expect((await member.client.issue.find({ issueId: second.id })).id).toBe(
			third.id,
		);
	});

	test("drops an assignee and watchers who aren't members of the target", async () => {
		const outsider = await createUser("outsider");
		await addMember(WORKSPACE, outsider.id, "member");
		await addMember(FROM, outsider.id, "member");
		const item = await createItem("Leaves someone behind", {
			assignee: outsider.id,
		});
		const moved = await member.client.issue.move({
			id: item.id,
			projectId: TO,
		});
		await eventBus.drain();
		expect(moved.assignee).toBe(null);
		expect(await watcherIds(moved.id)).toEqual([member.id]);
	});

	test("doesn't remind the assignee again about the same due date", async () => {
		const item = await createItem("Due before and after", {
			assignee: member.id,
		});
		await member.client.issue.update({ id: item.id, dueDate: "2041-05-11" });
		await eventBus.drain();
		await notificationsIdle();
		// In the server's own time zone, like the reminders.
		const remind = async (hour: number) => {
			await sendDueReminders(new Date(2041, 4, 10, hour).getTime());
			await notificationsIdle();
		};
		await remind(10);
		const reminder = async (issueId: string) =>
			(
				(await sql`
					SELECT type, readAt FROM notification
					WHERE userId = ${member.id} AND issueId = ${issueId}
				`) as { type: string; readAt: number | null }[]
			)[0];
		expect((await reminder(item.id))?.type).toBe("due_soon");
		await sql`
			UPDATE notification SET readAt = ${Date.now()}
			WHERE userId = ${member.id} AND issueId = ${item.id}
		`;

		const moved = await member.client.issue.move({
			id: item.id,
			projectId: TO,
		});
		await eventBus.drain();
		await notificationsIdle();
		await remind(15);
		// A second reminder would have marked it unread again.
		expect((await reminder(moved.id))?.readAt).not.toBe(null);
	});

	test("keeps pending digest entries for people in the target", async () => {
		const outsider = await createUser("digest-outsider");
		await addMember(WORKSPACE, outsider.id, "member");
		await addMember(FROM, outsider.id, "member");
		const item = await createItem("Waiting for a digest");
		for (const userId of [member.id, outsider.id]) {
			await sql`INSERT INTO email_digest_entry ${sql({
				userId,
				issueId: item.id,
				workspaceId: WORKSPACE,
				projectId: FROM,
				type: "comment",
				actorId: owner.id,
				actorLogin: null,
				createdAt: Date.now(),
			})}`;
		}

		const moved = await member.client.issue.move({
			id: item.id,
			projectId: TO,
		});
		await eventBus.drain();
		const entries = await sql`
			SELECT userId, issueId, projectId FROM email_digest_entry
			WHERE issueId IN (${item.id}, ${moved.id})
		`;
		expect([...entries]).toEqual([
			{ userId: member.id, issueId: moved.id, projectId: TO },
		]);
	});

	test("lands in the target's default state when it has none of the same kind", async () => {
		await createProject(owner, WORKSPACE, "MVD");
		await addMember("MVD", member.id, "member");
		const item = await createItem("Started somewhere", {
			state: stateIn(FROM, "started"),
		});
		const started = states.MVD?.filter((s) => s.group === "started") ?? [];
		for (const state of started) {
			await sql`DELETE FROM state WHERE id = ${state.id}`;
		}
		const moved = await member.client.issue.move({
			id: item.id,
			projectId: "MVD",
		});
		const fallback = states.MVD?.find((s) => s.isDefault);
		expect(moved.state).toBe(fallback?.id ?? "");
	});

	test("needs write access to both projects, in one workspace", async () => {
		const item = await createItem("Not yours to move");
		await expectCode(
			fromOnly.client.issue.move({ id: item.id, projectId: TO }),
			"FORBIDDEN",
		);
		await expectCode(
			guest.client.issue.move({ id: item.id, projectId: TO }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.issue.move({ id: item.id, projectId: FROM }),
			"BAD_REQUEST",
		);
		await expectCode(
			owner.client.issue.move({ id: item.id, projectId: ELSEWHERE }),
			"BAD_REQUEST",
		);
		expect((await member.client.issue.find({ issueId: item.id })).id).toBe(
			item.id,
		);
	});
});
