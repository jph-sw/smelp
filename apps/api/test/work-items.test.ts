import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { purgeTrash } = await import("../src/lib/trash");
const { eventBus } = await import("@smelp/events");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "work_item_tests";
const PROJECT = "WIT";
const OTHER_PROJECT = "OTH";

function first<T>(items: T[]): T {
	const [item] = items;
	if (item === undefined) throw new Error("Expected at least one item");
	return item;
}

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`wi-${name}-${userCount}@example.test`,
		name,
		`wi-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		displayName: user.displayName,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.9" },
		}),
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

let admin: User;
let member: User;
let guest: User;
let outsider: User;
let wsMember: User;
let stateIds: string[];

const newIssue = (title = "A work item") => ({
	title,
	description: "",
	state: first(stateIds),
	workspaceId: WORKSPACE,
	projectId: PROJECT,
});

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	guest = await createUser("guest");
	outsider = await createUser("outsider");
	wsMember = await createUser("wsmember");

	await admin.client.workspace.create({ name: "Work item tests" });
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	for (const user of [member, guest, wsMember]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(PROJECT, member.id, "member");
	await addMember(PROJECT, guest.id, "guest");

	const states = await admin.client.states.find({ projectId: PROJECT });
	stateIds = states.map((state) => state.id);
});

describe("a new project's states", () => {
	test("each default state gets its group's color", async () => {
		const states = await admin.client.states.find({ projectId: PROJECT });
		expect(
			states.map(({ name, group, color }) => ({ name, group, color })),
		).toEqual([
			{ name: "Backlog", group: "backlog", color: "#94a3b8" },
			{ name: "Todo", group: "unstarted", color: "#3b82f6" },
			{ name: "In Progress", group: "started", color: "#f59e0b" },
			{ name: "Done", group: "completed", color: "#22c55e" },
		]);
	});
});

describe("editing work items", () => {
	test("records who created and last changed a work item", async () => {
		const created = await admin.client.issue.create(newIssue());
		expect(created.createdBy).toBe(admin.id);

		await member.client.issue.update({ id: created.id, title: "  Renamed  " });
		const issue = await member.client.issue.find({ issueId: created.id });

		expect(issue.title).toBe("Renamed");
		expect(issue.createdByName).toBe(admin.displayName);
		expect(issue.updatedByName).toBe(member.displayName);
	});

	test("changes only the fields it is given", async () => {
		const created = await member.client.issue.create({
			...newIssue("Keep me"),
			description: "Keep this too",
		});
		const updated = await member.client.issue.update({
			id: created.id,
			assignee: member.id,
		});
		expect(updated).toMatchObject({
			title: "Keep me",
			description: "Keep this too",
			state: first(stateIds),
			assignee: member.id,
		});

		const cleared = await member.client.issue.update({
			id: created.id,
			assignee: null,
		});
		expect(cleared.assignee).toBeNull();
	});

	test("an update that changes nothing logs nothing", async () => {
		const created = await member.client.issue.create(newIssue("Same"));
		await Bun.sleep(5);
		const same = await member.client.issue.update({
			id: created.id,
			title: "Same",
		});
		expect(same.updatedAt).toBe(created.updatedAt);
	});

	test("rejects an empty title", async () => {
		const { id } = await member.client.issue.create(newIssue());
		await expectCode(
			member.client.issue.update({ id, title: "   " }),
			"BAD_REQUEST",
		);
	});

	test("only assigns to project members", async () => {
		const { id } = await member.client.issue.create(newIssue());
		await expectCode(
			member.client.issue.update({ id, assignee: wsMember.id }),
			"BAD_REQUEST",
		);
		await expectCode(
			member.client.issue.create({ ...newIssue(), assignee: outsider.id }),
			"BAD_REQUEST",
		);
	});

	test("guests and outsiders can't edit or delete", async () => {
		const { id } = await member.client.issue.create(newIssue());
		for (const user of [guest, outsider, wsMember]) {
			await expectCode(
				user.client.issue.update({ id, title: "Nope" }),
				user === guest ? "FORBIDDEN" : "NOT_FOUND",
			);
			await expectCode(
				user.client.issue.delete({ id }),
				user === guest ? "FORBIDDEN" : "NOT_FOUND",
			);
		}
	});

	test("deleting hides the work item, and emptying the trash removes it and its comments", async () => {
		const { id } = await member.client.issue.create(newIssue());
		await member.client.comments.create({ issueId: id, body: "Hello" });

		await member.client.issue.delete({ id });

		await expectCode(member.client.issue.find({ issueId: id }), "NOT_FOUND");
		await purgeTrash(Date.now() + 31 * 24 * 60 * 60 * 1000);
		expect(await sql`SELECT id FROM issue WHERE id = ${id}`).toHaveLength(0);
		const comments = await sql`SELECT id FROM comment WHERE issueId = ${id}`;
		expect(comments.length).toBe(0);
	});

	test("numbers aren't reused after a delete", async () => {
		const deleted = await member.client.issue.create(newIssue());
		await member.client.issue.delete({ id: deleted.id });
		const next = await member.client.issue.create(newIssue());
		expect(next.id).not.toBe(deleted.id);
	});
});

describe("work item types", () => {
	test("a project starts with Task, Bug, Story and Epic", async () => {
		const types = await guest.client.issueTypes.find({ projectId: PROJECT });
		expect(types.map(({ name, kind }) => ({ name, kind }))).toEqual([
			{ name: "Task", kind: "standard" },
			{ name: "Bug", kind: "bug" },
			{ name: "Story", kind: "standard" },
			{ name: "Epic", kind: "epic" },
		]);
	});

	test("the workspace's types list only projects the viewer can read", async () => {
		await admin.client.project.create({
			id: "PRV",
			name: "Private types",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const projectsOf = async (user: User) =>
			new Set(
				(
					await user.client.issueTypes.findForWorkspace({
						workspaceId: WORKSPACE,
					})
				).map((type) => type.projectId),
			);
		expect(await projectsOf(admin)).toEqual(
			new Set([PROJECT, OTHER_PROJECT, "PRV"]),
		);
		expect(await projectsOf(member)).toEqual(new Set([PROJECT]));
		await expect(
			member.client.issueTypes.find({ projectId: "PRV" }),
		).rejects.toThrow();
	});

	test("a new work item is a task unless it says otherwise", async () => {
		const task = await member.client.issue.create(newIssue());
		const bug = await member.client.issue.create({
			...newIssue(),
			type: "Bug",
		});

		expect((await member.client.issue.find({ issueId: task.id })).type).toBe(
			"Task",
		);
		expect((await member.client.issue.find({ issueId: bug.id })).type).toBe(
			"Bug",
		);
	});

	test("takes a type's name in any case and stores the type's own", async () => {
		const { id } = await member.client.issue.create({
			...newIssue(),
			type: " bug ",
		});
		expect((await member.client.issue.find({ issueId: id })).type).toBe("Bug");
		await member.client.issue.update({ id, type: "STORY" });
		expect((await member.client.issue.find({ issueId: id })).type).toBe(
			"Story",
		);
	});

	test("rejects a type the project doesn't have, naming the ones it has", async () => {
		await expect(
			member.client.issue.create({ ...newIssue(), type: "Incident" }),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: `${PROJECT} has no work item type "Incident". Its types are Task, Bug, Story, Epic.`,
		});
		const { id } = await member.client.issue.create(newIssue());
		await expectCode(
			member.client.issue.update({ id, type: "incident" }),
			"BAD_REQUEST",
		);
		expect((await member.client.issue.find({ issueId: id })).type).toBe("Task");
	});

	test("changing the type is saved and shows in the timeline", async () => {
		const { id } = await member.client.issue.create(newIssue());
		await member.client.issue.update({ id, type: "story" });
		await eventBus.drain();

		expect((await guest.client.issue.find({ issueId: id })).type).toBe("Story");
		const activity = await guest.client.activity.findForIssue({ issueId: id });
		expect(activity.map((entry) => entry.action)).toEqual([
			"created",
			"issue.updated",
		]);
		expect(activity[1]).toMatchObject({
			field: "type",
			oldValue: "Task",
			newValue: "Story",
		});
	});
});

describe("work item priority", () => {
	test("a new work item has no priority unless it says otherwise", async () => {
		const plain = await member.client.issue.create(newIssue());
		const high = await member.client.issue.create({
			...newIssue(),
			priority: "high",
		});

		expect(
			(await member.client.issue.find({ issueId: plain.id })).priority,
		).toBe("none");
		expect(
			(await member.client.issue.find({ issueId: high.id })).priority,
		).toBe("high");
	});

	test("rejects a priority that isn't one of the known ones", async () => {
		await expectCode(
			member.client.issue.create({
				...newIssue(),
				priority: "High" as "high",
			}),
			"BAD_REQUEST",
		);
		const { id } = await member.client.issue.create(newIssue());
		await expectCode(
			member.client.issue.update({ id, priority: "p1" as "high" }),
			"BAD_REQUEST",
		);
		expect((await member.client.issue.find({ issueId: id })).priority).toBe(
			"none",
		);
	});

	test("changing the priority is saved and shows in the timeline", async () => {
		const { id } = await member.client.issue.create(newIssue());
		await member.client.issue.update({ id, priority: "urgent" });
		await eventBus.drain();

		expect((await guest.client.issue.find({ issueId: id })).priority).toBe(
			"urgent",
		);
		const activity = await guest.client.activity.findForIssue({ issueId: id });
		expect(activity.map((entry) => entry.action)).toEqual([
			"created",
			"issue.updated",
		]);
		expect(activity[1]).toMatchObject({
			field: "priority",
			oldValue: "none",
			newValue: "urgent",
		});
	});
});

describe("due dates", () => {
	test("a work item can be created with a due date", async () => {
		const created = await member.client.issue.create({
			...newIssue(),
			dueDate: "2026-11-20",
		});
		expect(created.dueDate).toBe("2026-11-20");
		expect(
			(await member.client.issue.find({ issueId: created.id })).dueDate,
		).toBe("2026-11-20");
		await eventBus.drain();

		const activity = await guest.client.activity.findForIssue({
			issueId: created.id,
		});
		expect(activity.map((entry) => entry.action)).toEqual([
			"created",
			"issue.updated",
		]);
		expect(activity[1]).toMatchObject({
			field: "dueDate",
			oldValue: null,
			newValue: "2026-11-20",
		});
	});

	test("without a due date it has none", async () => {
		const created = await member.client.issue.create(newIssue());
		expect(
			(await member.client.issue.find({ issueId: created.id })).dueDate,
		).toBeNull();
	});

	test("changing and clearing the due date is saved and shows in the timeline", async () => {
		const { id } = await member.client.issue.create(newIssue());
		const set = await member.client.issue.update({ id, dueDate: "2026-11-20" });
		expect(set.dueDate).toBe("2026-11-20");
		const moved = await member.client.issue.update({
			id,
			dueDate: "2026-12-01",
		});
		expect(moved.dueDate).toBe("2026-12-01");
		const untouched = await member.client.issue.update({
			id,
			title: "Renamed",
		});
		expect(untouched.dueDate).toBe("2026-12-01");
		const cleared = await member.client.issue.update({ id, dueDate: null });
		expect(cleared.dueDate).toBeNull();
		await eventBus.drain();

		const activity = await guest.client.activity.findForIssue({ issueId: id });
		const dueDates = activity
			.filter((entry) => entry.field === "dueDate")
			.map((entry) => [entry.oldValue, entry.newValue]);
		expect(dueDates).toEqual([
			[null, "2026-11-20"],
			["2026-11-20", "2026-12-01"],
			["2026-12-01", null],
		]);
	});

	test("rejects a due date that isn't a real day", async () => {
		for (const dueDate of [
			"2026-02-30",
			"20/Nov/26",
			"2026-11-20T10:00",
			"",
			"0001-01-01",
			"1969-12-31",
			"2101-01-01",
			"9999-12-31",
		]) {
			await expectCode(
				member.client.issue.create({ ...newIssue(), dueDate }),
				"BAD_REQUEST",
			);
		}
		const { id } = await member.client.issue.create({
			...newIssue(),
			dueDate: "2026-11-20",
		});
		await expectCode(
			member.client.issue.update({ id, dueDate: "2026-13-01" }),
			"BAD_REQUEST",
		);
		expect((await member.client.issue.find({ issueId: id })).dueDate).toBe(
			"2026-11-20",
		);
	});
});

describe("estimates", () => {
	test("a work item can be created with an estimate", async () => {
		const created = await member.client.issue.create({
			...newIssue(),
			estimate: 0.5,
		});
		expect(
			(await member.client.issue.find({ issueId: created.id })).estimate,
		).toBe(0.5);
		await eventBus.drain();

		const activity = await guest.client.activity.findForIssue({
			issueId: created.id,
		});
		expect(activity[1]).toMatchObject({
			field: "estimate",
			oldValue: null,
			newValue: "0.5",
		});
	});

	test("without an estimate it has none", async () => {
		const created = await member.client.issue.create(newIssue());
		expect(
			(await member.client.issue.find({ issueId: created.id })).estimate,
		).toBeNull();
	});

	test("setting, changing and clearing the estimate shows in the timeline", async () => {
		const { id } = await member.client.issue.create(newIssue());
		expect(
			(await member.client.issue.update({ id, estimate: 3 })).estimate,
		).toBe(3);
		expect(
			(await member.client.issue.update({ id, estimate: 5 })).estimate,
		).toBe(5);
		expect(
			(await member.client.issue.update({ id, title: "Renamed" })).estimate,
		).toBe(5);
		expect(
			(await member.client.issue.update({ id, estimate: null })).estimate,
		).toBeNull();
		await eventBus.drain();

		const activity = await guest.client.activity.findForIssue({ issueId: id });
		expect(
			activity
				.filter((entry) => entry.field === "estimate")
				.map((entry) => [entry.oldValue, entry.newValue]),
		).toEqual([
			[null, "3"],
			["3", "5"],
			["5", null],
		]);
	});

	test("rejects a negative or out-of-range estimate", async () => {
		for (const estimate of [-1, 1001, Number.NaN]) {
			await expectCode(
				member.client.issue.create({ ...newIssue(), estimate }),
				"BAD_REQUEST",
			);
		}
		const { id } = await member.client.issue.create({
			...newIssue(),
			estimate: 8,
		});
		await expectCode(
			member.client.issue.update({ id, estimate: -3 }),
			"BAD_REQUEST",
		);
		expect((await member.client.issue.find({ issueId: id })).estimate).toBe(8);
	});
});

describe("assigning on create", () => {
	test("a project member can be assigned right away", async () => {
		const created = await member.client.issue.create({
			...newIssue("Assigned on create"),
			assignee: guest.id,
		});
		expect(created.assignee).toBe(guest.id);

		const issue = await member.client.issue.find({ issueId: created.id });
		expect(issue.assignee).toBe(guest.id);
	});

	test("rejects unknown users and people outside the project", async () => {
		for (const assignee of [crypto.randomUUID(), outsider.id, wsMember.id]) {
			await expectCode(
				member.client.issue.create({ ...newIssue(), assignee }),
				"BAD_REQUEST",
			);
		}
	});

	test("without an assignee it stays unassigned", async () => {
		const created = await member.client.issue.create(newIssue());
		const issue = await member.client.issue.find({ issueId: created.id });
		expect(issue.assignee).toBeNull();
	});

	test("the timeline shows the assignment", async () => {
		const { id } = await member.client.issue.create({
			...newIssue(),
			assignee: member.id,
		});
		await eventBus.drain();

		const activity = await member.client.activity.findForIssue({ issueId: id });
		expect(activity.map((entry) => entry.action)).toEqual([
			"created",
			"assigned",
		]);
		expect(activity[1]).toMatchObject({ oldValue: null, newValue: member.id });
	});
});

describe("comments", () => {
	let issueId: string;

	beforeAll(async () => {
		issueId = (await member.client.issue.create(newIssue())).id;
	});

	test("members can comment and everyone in the project can read", async () => {
		const { id } = await member.client.comments.create({
			issueId,
			body: "  First!  ",
		});
		const comments = (await guest.client.comments.find({ issueId })).items;
		expect(comments.find((comment) => comment.id === id)).toMatchObject({
			body: "First!",
			authorName: member.displayName,
		});
	});

	test("rejects empty comments", () =>
		expectCode(
			member.client.comments.create({ issueId, body: "   " }),
			"BAD_REQUEST",
		));

	test("guests can comment and delete their own comments", async () => {
		const comment = await guest.client.comments.create({
			issueId,
			body: "A guest's view",
		});
		expect(comment.authorId).toBe(guest.id);

		await guest.client.comments.delete({ id: comment.id });
	});

	test("guests are still read-only for the work item itself", () =>
		expectCode(
			guest.client.issue.update({ id: issueId, title: "Nope" }),
			"FORBIDDEN",
		));

	test("people outside the project can't comment", async () => {
		for (const user of [outsider, wsMember]) {
			await expectCode(
				user.client.comments.create({ issueId, body: "Hi" }),
				"NOT_FOUND",
			);
		}
	});

	test("outsiders can't read comments", () =>
		expectCode(outsider.client.comments.find({ issueId }), "NOT_FOUND"));

	test("authors and project admins can delete, others can't", async () => {
		const mine = await member.client.comments.create({ issueId, body: "a" });
		const another = await member.client.comments.create({ issueId, body: "b" });

		await expectCode(
			guest.client.comments.delete({ id: mine.id }),
			"FORBIDDEN",
		);
		await expectCode(
			outsider.client.comments.delete({ id: mine.id }),
			"NOT_FOUND",
		);

		await member.client.comments.delete({ id: mine.id });
		await admin.client.comments.delete({ id: another.id });
	});

	describe("editing", () => {
		test("authors can edit their comments, which marks them edited", async () => {
			const created = await guest.client.comments.create({
				issueId,
				body: "Frist",
			});
			expect(created.editedAt).toBeNull();

			const before = Date.now();
			const updated = await guest.client.comments.update({
				commentId: created.id,
				body: "  First  ",
			});
			expect(updated.body).toBe("First");
			expect(updated.editedAt).toBeGreaterThanOrEqual(before);

			const comments = (await member.client.comments.find({ issueId })).items;
			expect(comments.find((c) => c.id === created.id)).toMatchObject({
				body: "First",
				editedAt: updated.editedAt,
				createdAt: created.createdAt,
				authorName: guest.displayName,
			});
		});

		test("logs the edit without the comment's text", async () => {
			const { id } = await member.client.comments.create({
				issueId,
				body: "Old words",
			});
			await member.client.comments.update({
				commentId: id,
				body: "Secret words",
			});
			await eventBus.drain();

			const logs = (await sql`
				SELECT action, actorId, metadata FROM activity_logs
				WHERE entityType = 'comment' AND entityId = ${id}
				ORDER BY createdAt ASC
			`) as { action: string; actorId: string; metadata: string }[];
			expect(logs.map((log) => log.action)).toEqual([
				"commented",
				"comment.updated",
			]);
			expect(logs[1]?.actorId).toBe(member.id);
			expect(JSON.stringify(logs)).not.toContain("Secret words");
		});

		test("nobody else can edit, not even a project admin", async () => {
			const { id } = await member.client.comments.create({
				issueId,
				body: "Mine",
			});
			for (const user of [guest, admin, outsider]) {
				await expectCode(
					user.client.comments.update({ commentId: id, body: "Theirs" }),
					user === outsider ? "NOT_FOUND" : "FORBIDDEN",
				);
			}
			const comments = (await member.client.comments.find({ issueId })).items;
			expect(comments.find((c) => c.id === id)).toMatchObject({
				body: "Mine",
				editedAt: null,
			});
		});

		test("signed-out people can't edit", async () => {
			const { id } = await member.client.comments.create({
				issueId,
				body: "Mine",
			});
			const anonymous = createRouterClient(router, {
				context: { headers: new Headers(), ip: "198.51.100.9" },
			});
			await expectCode(
				anonymous.comments.update({ commentId: id, body: "Hacked" }),
				"UNAUTHORIZED",
			);
		});

		test("rejects empty and overlong bodies", async () => {
			const { id } = await member.client.comments.create({
				issueId,
				body: "Mine",
			});
			for (const body of ["", "   ", "x".repeat(10_001)]) {
				await expectCode(
					member.client.comments.update({ commentId: id, body }),
					"BAD_REQUEST",
				);
			}
		});

		test("editing a missing comment is not found", () =>
			expectCode(
				member.client.comments.update({ commentId: "nope", body: "Hi" }),
				"NOT_FOUND",
			));
	});
});

describe("activity", () => {
	test("lists an issue's changes with who made them", async () => {
		const { id } = await member.client.issue.create(newIssue());
		await member.client.issue.update({ id, state: first(stateIds.slice(1)) });
		await member.client.issue.update({ id, assignee: member.id });
		await member.client.issue.update({ id, description: "Secret plans" });
		await eventBus.drain();

		const activity = await guest.client.activity.findForIssue({ issueId: id });

		expect(activity.map((entry) => entry.action)).toEqual([
			"created",
			"status_changed",
			"assigned",
			"issue.updated",
		]);
		expect(first(activity).actorName).toBe(member.displayName);
		expect(JSON.stringify(activity)).not.toContain("Secret plans");
	});

	test("keeps a deleted state's name for the timeline", async () => {
		const review = await admin.client.state.create({
			projectId: PROJECT,
			name: "Review",
			color: "#336699",
			group: "started",
		});
		const done = stateIds.at(-1) ?? "";
		const { id } = await member.client.issue.create({
			...newIssue(),
			state: review.id,
		});
		await admin.client.state.delete({ id: review.id, moveToStateId: done });
		await eventBus.drain();

		const activity = await guest.client.activity.findForIssue({ issueId: id });
		expect(activity.at(-1)).toMatchObject({
			action: "status_changed",
			oldValue: review.id,
			oldName: "Review",
			newName: "Done",
		});
	});

	test("outsiders can't read activity", async () => {
		const { id } = await member.client.issue.create(newIssue());
		await expectCode(
			outsider.client.activity.findForIssue({ issueId: id }),
			"NOT_FOUND",
		);
	});
});

describe("my work", () => {
	test("lists open work assigned to me in that workspace", async () => {
		const states = await member.client.states.find({ projectId: PROJECT });
		const done = states.find((state) => state.group === "completed");
		if (!done) throw new Error("Expected a completed state");

		const open = await member.client.issue.create({
			...newIssue("Open one"),
			assignee: member.id,
		});
		const closed = await member.client.issue.create({
			...newIssue("Closed one"),
			assignee: member.id,
			state: done.id,
		});
		const someoneElses = await member.client.issue.create({
			...newIssue("Not mine"),
			assignee: admin.id,
		});

		const ids = (
			await member.client.issues.findMine({ workspaceId: WORKSPACE })
		).items.map((issue) => issue.id);

		expect(ids).toContain(open.id);
		expect(ids).not.toContain(closed.id);
		expect(ids).not.toContain(someoneElses.id);
	});

	test("lists open work I filed that someone else may own", async () => {
		const filed = await member.client.issue.create({
			...newIssue("Filed for admin"),
			assignee: admin.id,
		});
		const theirs = await admin.client.issue.create(newIssue("Admin's own"));

		const ids = (
			await member.client.issues.findMine({
				workspaceId: WORKSPACE,
				list: "created",
			})
		).items.map((issue) => issue.id);

		expect(ids).toContain(filed.id);
		expect(ids).not.toContain(theirs.id);
	});

	test("lists items I watch that someone else filed and owns", async () => {
		const watched = await admin.client.issue.create({
			...newIssue("Watched"),
			assignee: admin.id,
		});
		await member.client.issue.setWatching({
			issueId: watched.id,
			watching: true,
		});
		const unwatched = await admin.client.issue.create(newIssue("Unwatched"));
		const myOwn = await member.client.issue.create({
			...newIssue("Mine, auto-watched"),
			assignee: member.id,
		});

		const ids = (
			await member.client.issues.findMine({
				workspaceId: WORKSPACE,
				list: "watching",
			})
		).items.map((issue) => issue.id);

		expect(ids).toContain(watched.id);
		expect(ids).not.toContain(unwatched.id);
		expect(ids).not.toContain(myOwn.id);
	});

	test("lists open work of mine due by a day, overdue first", async () => {
		const states = await member.client.states.find({ projectId: PROJECT });
		const done = states.find((state) => state.group === "completed");
		if (!done) throw new Error("Expected a completed state");
		const mine = (title: string, dueDate: string, extra = {}) =>
			member.client.issue.create({
				...newIssue(title),
				assignee: member.id,
				dueDate,
				...extra,
			});

		const overdue = await mine("Overdue", "2001-01-01");
		const soon = await mine("Due soon", "2001-01-05");
		const later = await mine("Due later", "2001-02-01");
		const finished = await mine("Overdue but done", "2001-01-01", {
			state: done.id,
		});
		const watched = await admin.client.issue.create({
			...newIssue("Watched, overdue"),
			dueDate: "2001-01-02",
		});
		await member.client.issue.setWatching({
			issueId: watched.id,
			watching: true,
		});
		const unrelated = await admin.client.issue.create({
			...newIssue("Not mine, overdue"),
			dueDate: "2001-01-01",
		});

		const ids = (
			await member.client.issues.findMyDue({
				workspaceId: WORKSPACE,
				dueBy: "2001-01-07",
			})
		).items.map((issue) => issue.id);

		expect(ids).toEqual(
			expect.arrayContaining([overdue.id, watched.id, soon.id]),
		);
		expect(ids.indexOf(overdue.id)).toBeLessThan(ids.indexOf(watched.id));
		expect(ids.indexOf(watched.id)).toBeLessThan(ids.indexOf(soon.id));
		expect(ids).not.toContain(later.id);
		expect(ids).not.toContain(finished.id);
		expect(ids).not.toContain(unrelated.id);
	});

	test("outsiders can't list a workspace's work", () =>
		expectCode(
			outsider.client.issues.findMine({ workspaceId: WORKSPACE }),
			"NOT_FOUND",
		));
});

describe("board and list results", () => {
	test("leave descriptions out, which the item itself still has", async () => {
		const created = await member.client.issue.create({
			...newIssue("Long description"),
			description: "x".repeat(10_000),
			assignee: member.id,
		});

		const board = (await member.client.issues.find({ projectId: PROJECT }))
			.items;
		const card = board.find((issue) => issue.id === created.id);
		expect(card?.title).toBe("Long description");
		expect(card).not.toHaveProperty("description");

		const mine = (
			await member.client.issues.findMine({
				workspaceId: WORKSPACE,
			})
		).items;
		const listed = mine.find((issue) => issue.id === created.id);
		expect(listed?.stateName).toBeString();
		expect(listed).not.toHaveProperty("description");

		const item = await member.client.issue.find({ issueId: created.id });
		expect(item.description).toHaveLength(10_000);
	});
});

describe("project settings", () => {
	test("admins can edit a project, others can't", async () => {
		const updated = await admin.client.project.update({
			projectId: PROJECT,
			name: "Renamed project",
			description: "New",
			icon: "Briefcase01Icon",
		});
		expect(updated).toMatchObject({
			name: "Renamed project",
			description: "New",
			access: "public",
		});

		for (const user of [member, guest, outsider]) {
			await expectCode(
				user.client.project.update({ projectId: PROJECT, name: "Nope" }),
				user === outsider ? "NOT_FOUND" : "FORBIDDEN",
			);
		}
	});
});

describe("states", () => {
	const statesOf = (projectId: string) =>
		admin.client.states.find({ projectId });

	test("new projects keep their states in workflow order", async () => {
		await admin.client.project.create({
			id: "WFO",
			name: "Workflow order",
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const states = await statesOf("WFO");
		expect(states.map((state) => state.name)).toEqual([
			"Backlog",
			"Todo",
			"In Progress",
			"Done",
		]);
	});

	test("admins can add, edit and reorder states", async () => {
		const created = await admin.client.state.create({
			projectId: OTHER_PROJECT,
			name: "In Review",
			color: "#336699",
			group: "started",
		});
		expect(created.position).toBe(4);

		const updated = await admin.client.state.update({
			id: created.id,
			name: "Reviewing",
		});
		expect(updated).toMatchObject({ name: "Reviewing", color: "#336699" });

		const ids = (await statesOf(OTHER_PROJECT)).map((state) => state.id);
		const reversed = [...ids].reverse();
		await admin.client.state.reorder({
			projectId: OTHER_PROJECT,
			stateIds: reversed,
		});
		expect((await statesOf(OTHER_PROJECT)).map((state) => state.id)).toEqual(
			reversed,
		);
		await admin.client.state.reorder({
			projectId: OTHER_PROJECT,
			stateIds: ids,
		});
	});

	test("a state's WIP limit can be set and cleared", async () => {
		const state = first(await statesOf(OTHER_PROJECT));
		expect(state.wipLimit).toBeNull();

		const limited = await admin.client.state.update({
			id: state.id,
			wipLimit: 2,
		});
		expect(limited).toMatchObject({ wipLimit: 2, name: state.name });

		// Leaving it out keeps it.
		const renamed = await admin.client.state.update({
			id: state.id,
			color: "#123456",
		});
		expect(renamed.wipLimit).toBe(2);

		for (const wipLimit of [0, 1.5, 1000]) {
			await expectCode(
				admin.client.state.update({ id: state.id, wipLimit }),
				"BAD_REQUEST",
			);
		}

		const cleared = await admin.client.state.update({
			id: state.id,
			wipLimit: null,
			color: state.color,
		});
		expect(cleared.wipLimit).toBeNull();
	});

	test("reorder must list each state once", async () => {
		const ids = (await statesOf(OTHER_PROJECT)).map((state) => state.id);
		await expectCode(
			admin.client.state.reorder({
				projectId: OTHER_PROJECT,
				stateIds: ids.slice(1),
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.state.reorder({
				projectId: OTHER_PROJECT,
				stateIds: [first(ids), first(ids), ...ids.slice(2)],
			}),
			"BAD_REQUEST",
		);
	});

	test("rejects a color that isn't a hex value", () =>
		expectCode(
			admin.client.state.create({
				projectId: OTHER_PROJECT,
				name: "Bad",
				color: "red;background:url(x)",
				group: "started",
			}),
			"BAD_REQUEST",
		));

	test("the default can move but not be cleared or deleted", async () => {
		const states = await statesOf(OTHER_PROJECT);
		const current = states.find((state) => state.isDefault);
		const other = states.find((state) => !state.isDefault);
		if (!current || !other) throw new Error("Expected default and other");

		await expectCode(
			admin.client.state.delete({ id: current.id, moveToStateId: other.id }),
			"BAD_REQUEST",
		);

		await admin.client.state.update({ id: other.id, isDefault: true });
		const defaults = (await statesOf(OTHER_PROJECT)).filter(
			(state) => state.isDefault,
		);
		expect(defaults.map((state) => state.id)).toEqual([other.id]);

		await admin.client.state.update({ id: current.id, isDefault: true });
	});

	test("deleting moves its work items to the chosen state and logs each move", async () => {
		const target = first(await statesOf(OTHER_PROJECT));
		const doomed = await admin.client.state.create({
			projectId: OTHER_PROJECT,
			name: "Doomed",
			color: "#000000",
			group: "started",
		});
		const issues = await Promise.all(
			[1, 2].map(() =>
				admin.client.issue.create({
					...newIssue(),
					projectId: OTHER_PROJECT,
					state: doomed.id,
				}),
			),
		);

		await admin.client.state.delete({
			id: doomed.id,
			moveToStateId: target.id,
		});
		await eventBus.drain();

		for (const issue of issues) {
			const moved = await admin.client.issue.find({ issueId: issue.id });
			expect(moved.state).toBe(target.id);
			const activity = await admin.client.activity.findForIssue({
				issueId: issue.id,
			});
			expect(activity.map((entry) => entry.action)).toEqual([
				"created",
				"status_changed",
			]);
			expect(activity[1]).toMatchObject({
				oldValue: doomed.id,
				newValue: target.id,
				actorName: admin.displayName,
			});
		}
	});

	test("can't move work items to itself or another project", async () => {
		const states = await statesOf(OTHER_PROJECT);
		const victim = first(states.filter((state) => !state.isDefault));
		const foreign = first(await statesOf(PROJECT));

		await expectCode(
			admin.client.state.delete({ id: victim.id, moveToStateId: victim.id }),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.state.delete({ id: victim.id, moveToStateId: foreign.id }),
			"BAD_REQUEST",
		);
	});

	test("members and outsiders can't manage states", async () => {
		const state = first(await statesOf(PROJECT));
		const add = {
			projectId: PROJECT,
			name: "Nope",
			color: "#000000",
			group: "started" as const,
		};
		for (const user of [member, guest, outsider]) {
			await expectCode(
				user.client.state.create(add),
				user === outsider ? "NOT_FOUND" : "FORBIDDEN",
			);
			await expectCode(
				user.client.state.update({ id: state.id, name: "Nope" }),
				user === outsider ? "NOT_FOUND" : "FORBIDDEN",
			);
			await expectCode(
				user.client.state.reorder({ projectId: PROJECT, stateIds: [] }),
				user === outsider ? "NOT_FOUND" : "FORBIDDEN",
			);
		}
	});
});
