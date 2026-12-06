import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");
const { MAX_AUTOMATION_DEPTH } = await import("../src/lib/automation");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "automation_rule_tests";
const PROJECT = "ARL";

const clientWith = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.40" } });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const displayName = `arule-${name}-${userCount}`;
	const { session, user } = await auth.signUp(
		`${displayName}@example.test`,
		`Arule ${name}`,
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
let member: User;
let reviewer: User;
let states: Record<string, string>;

const settle = () => eventBus.drain();

async function newItem(title = "Automated item") {
	const item = await admin.client.issue.create({
		title,
		description: "",
		state: states.Todo as string,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});
	await settle();
	return item.id;
}

async function stateNamed(name: string) {
	const created = await admin.client.state.create({
		projectId: PROJECT,
		name,
		color: "#8b5cf6",
		group: "started",
	});
	return created.id;
}

async function label(name: string) {
	const created = await admin.client.labels.create({
		projectId: PROJECT,
		name,
		color: "#3b82f6",
	});
	return created.id;
}

const runsOf = async (ruleId: string) =>
	(await admin.client.automationRules.runs({ projectId: PROJECT, ruleId }))
		.items;

const item = async (id: string) =>
	(await sql`SELECT * FROM issue WHERE id = ${id}`)[0] as {
		state: string;
		assignee: string | null;
		priority: string;
	};

async function clearRules() {
	await settle();
	await sql`DELETE FROM automation_rule WHERE projectId = ${PROJECT}`;
}

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	reviewer = await createUser("reviewer");
	await admin.client.workspace.create({ name: "Automation rule tests" });
	await admin.client.project.create({
		id: PROJECT,
		name: "Automation",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	for (const user of [member, reviewer]) {
		await addMember(WORKSPACE, user.id, "member");
		await addMember(PROJECT, user.id, "member");
	}
	const found = await admin.client.states.find({ projectId: PROJECT });
	states = Object.fromEntries(found.map((state) => [state.name, state.id]));
	states["In Review"] = await stateNamed("In Review");
	await settle();
});

describe("running rules", () => {
	test("a state change to In Review assigns the reviewer, names the rule in the timeline and logs the run", async () => {
		await clearRules();
		const rule = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Hand to review",
			trigger: { type: "state_changed", toStateId: states["In Review"] },
			actions: [{ type: "set_assignee", userId: reviewer.id }],
		});
		const id = await newItem();

		await member.client.issue.update({ id, state: states["In Review"] });
		await settle();

		expect((await item(id)).assignee).toBe(reviewer.id);
		const timeline = await member.client.activity.findForIssue({ issueId: id });
		const assigned = timeline.find((entry) => entry.action === "assigned");
		expect(assigned).toMatchObject({
			actorName: "Automation: Hand to review",
			newValue: reviewer.id,
		});
		const moved = timeline.find((entry) => entry.action === "status_changed");
		expect(moved?.actorName).toBe(member.displayName);

		const runs = await runsOf(rule.id);
		expect(runs).toHaveLength(1);
		expect(runs[0]).toMatchObject({
			issueId: id,
			outcome: "success",
			error: null,
			depth: 1,
			ruleName: "Hand to review",
		});
	});

	test("a rule leaves items in other states, and a disabled rule doesn't run", async () => {
		await clearRules();
		const rule = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Only review",
			trigger: { type: "state_changed", toStateId: states["In Review"] },
			actions: [{ type: "set_priority", priority: "high" }],
		});
		const id = await newItem();
		await member.client.issue.update({ id, state: states["In Progress"] });
		await settle();
		expect((await item(id)).priority).toBe("none");

		await admin.client.automationRules.setEnabled({
			id: rule.id,
			enabled: false,
		});
		await member.client.issue.update({ id, state: states["In Review"] });
		await settle();
		expect((await item(id)).priority).toBe("none");
		expect(await runsOf(rule.id)).toHaveLength(0);
	});

	test("conditions test the item against the search", async () => {
		await clearRules();
		const rule = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Urgent bugs",
			trigger: { type: "item_created" },
			conditions: { query: "type:bug" },
			actions: [{ type: "set_priority", priority: "urgent" }],
		});
		const task = await newItem("A task");
		const bug = (
			await admin.client.issue.create({
				title: "A bug",
				description: "",
				type: "bug",
				state: states.Todo as string,
				workspaceId: WORKSPACE,
				projectId: PROJECT,
			})
		).id;
		await settle();
		expect((await item(task)).priority).toBe("none");
		expect((await item(bug)).priority).toBe("urgent");
		expect((await runsOf(rule.id)).map((run) => run.issueId)).toEqual([bug]);
	});

	test("labels, comments, due dates and other triggers", async () => {
		await clearRules();
		const triage = await label("arule-triage");
		await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Triage on comment",
			trigger: { type: "comment_added" },
			actions: [
				{ type: "add_label", labelId: triage },
				{ type: "set_due_date", inDays: 0 },
			],
		});
		await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Explain triage",
			trigger: { type: "label_added", labelId: triage },
			actions: [{ type: "add_comment", body: "Someone will look soon." }],
		});
		const id = await newItem();
		await member.client.comments.create({ issueId: id, body: "Help?" });
		await settle();

		const labels =
			await sql`SELECT labelId FROM issue_label WHERE issueId = ${id}`;
		expect(labels).toEqual([{ labelId: triage }]);
		const due = (await sql`SELECT dueDate FROM issue WHERE id = ${id}`)[0];
		expect(due.dueDate).toBe(new Date().toISOString().slice(0, 10));
		const { items } = await member.client.comments.find({ issueId: id });
		expect(items.map((c) => [c.authorName, c.body])).toEqual([
			[member.displayName, "Help?"],
			["Automation: Explain triage", "Someone will look soon."],
		]);
		// The rule's own comment didn't start the comment rule again.
		const runs = await admin.client.automationRules.runs({
			projectId: PROJECT,
		});
		expect(runs.items.map((run) => run.ruleName).sort()).toEqual([
			"Explain triage",
			"Triage on comment",
		]);
	});
});

describe("guards", () => {
	test("rules that undo each other run once each, and a rule doesn't start itself", async () => {
		await clearRules();
		const forth = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Forth",
			trigger: { type: "state_changed", toStateId: states.Todo },
			actions: [
				{ type: "set_state", stateId: states["In Progress"] as string },
			],
		});
		const back = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Back",
			trigger: { type: "state_changed", toStateId: states["In Progress"] },
			actions: [{ type: "set_state", stateId: states.Todo as string }],
		});
		const self = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Always the reviewer",
			trigger: { type: "assignee_changed" },
			actions: [{ type: "set_assignee", userId: reviewer.id }],
		});
		const id = await newItem();
		await member.client.issue.update({ id, state: states.Backlog });
		await settle();

		await member.client.issue.update({ id, state: states.Todo });
		await settle();
		expect((await item(id)).state).toBe(states.Todo as string);
		expect(await runsOf(forth.id)).toHaveLength(1);
		const backRuns = await runsOf(back.id);
		expect(backRuns).toHaveLength(1);
		expect(backRuns[0]?.depth).toBe(2);

		await member.client.issue.update({ id, assignee: member.id });
		await settle();
		expect((await item(id)).assignee).toBe(reviewer.id);
		expect(await runsOf(self.id)).toHaveLength(1);
	});

	test(`a chain of rules stops at a depth of ${MAX_AUTOMATION_DEPTH}`, async () => {
		await clearRules();
		const labels: string[] = [];
		for (let n = 0; n <= MAX_AUTOMATION_DEPTH + 1; n++) {
			labels.push(await label(`arule-chain-${n}`));
		}
		const rules = [];
		for (let n = 0; n <= MAX_AUTOMATION_DEPTH; n++) {
			rules.push(
				await admin.client.automationRules.create({
					projectId: PROJECT,
					name: `Chain ${n}`,
					trigger: { type: "label_added", labelId: labels[n] },
					actions: [{ type: "add_label", labelId: labels[n + 1] as string }],
				}),
			);
		}
		const id = await newItem();
		await member.client.issue.setLabels({
			id,
			labelIds: [labels[0] as string],
		});
		await settle();

		const has = (
			(await sql`SELECT labelId FROM issue_label WHERE issueId = ${id}`) as {
				labelId: string;
			}[]
		).map((row) => row.labelId);
		expect(has.sort()).toEqual(
			labels.slice(0, MAX_AUTOMATION_DEPTH + 1).sort(),
		);
		for (let n = 0; n < MAX_AUTOMATION_DEPTH; n++) {
			const runs = await runsOf(rules[n]?.id as string);
			expect(runs).toMatchObject([{ outcome: "success", depth: n + 1 }]);
		}
		const stopped = await runsOf(rules[MAX_AUTOMATION_DEPTH]?.id as string);
		expect(stopped).toHaveLength(1);
		expect(stopped[0]).toMatchObject({
			outcome: "skipped",
			depth: MAX_AUTOMATION_DEPTH + 1,
		});
		expect(stopped[0]?.error).toContain("at most 5");
	});

	test("a rule naming a deleted state or a person who left shows as broken and doesn't run", async () => {
		await clearRules();
		const doomed = await stateNamed("Doomed");
		const leaver = await createUser("leaver");
		await addMember(PROJECT, leaver.id, "member");
		const rule = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Broken",
			trigger: { type: "priority_changed" },
			actions: [
				{ type: "set_state", stateId: doomed },
				{ type: "set_assignee", userId: leaver.id },
				{ type: "add_comment", body: "Never posted." },
			],
		});
		expect(
			await admin.client.automationRules.find({ projectId: PROJECT }),
		).toMatchObject([{ id: rule.id, problems: [], lastRun: null }]);
		await admin.client.state.delete({
			id: doomed,
			moveToStateId: states.Todo as string,
		});
		await sql`DELETE FROM auth_space_member WHERE spaceId = ${PROJECT} AND userId = ${leaver.id}`;
		const id = await newItem();

		await member.client.issue.update({ id, priority: "low" });
		await settle();

		expect(await item(id)).toMatchObject({
			priority: "low",
			state: states.Todo,
			assignee: null,
		});
		const runs = await runsOf(rule.id);
		expect(runs).toHaveLength(1);
		expect(runs[0]?.outcome).toBe("skipped");
		expect(runs[0]?.error).toContain("the rule is broken");
		const { items } = await member.client.comments.find({ issueId: id });
		expect(items).toEqual([]);
		const [found] = await admin.client.automationRules.find({
			projectId: PROJECT,
		});
		expect(found?.problems).toEqual([
			"The state it moves items to was deleted.",
			`${leaver.displayName} isn't a project member any more.`,
		]);
		expect(found?.lastRun).toMatchObject({ issueId: id, outcome: "skipped" });
	});
});

describe("managing rules", () => {
	test("only project admins reach the routes", async () => {
		await clearRules();
		const rule = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Admins only",
			trigger: { type: "item_created" },
			actions: [{ type: "set_priority", priority: "low" }],
		});
		const outsider = await createUser("outsider");
		const calls = (user: User) => [
			() => user.client.automationRules.find({ projectId: PROJECT }),
			() =>
				user.client.automationRules.create({
					projectId: PROJECT,
					name: "Mine",
					trigger: { type: "item_created" },
					actions: [{ type: "set_priority", priority: "low" }],
				}),
			() =>
				user.client.automationRules.update({ id: rule.id, name: "Renamed" }),
			() =>
				user.client.automationRules.setEnabled({ id: rule.id, enabled: false }),
			() => user.client.automationRules.delete({ id: rule.id }),
			() => user.client.automationRules.runs({ projectId: PROJECT }),
		];
		for (const call of calls(member)) {
			await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
		}
		for (const call of calls(outsider)) {
			await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND" });
		}
		expect(
			await admin.client.automationRules.find({ projectId: PROJECT }),
		).toMatchObject([{ id: rule.id, name: "Admins only", enabled: true }]);
	});

	test("update, enable and delete", async () => {
		await clearRules();
		const rule = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Editable",
			enabled: false,
			trigger: { type: "item_created" },
			actions: [{ type: "set_priority", priority: "low" }],
		});
		expect(rule).toMatchObject({
			enabled: false,
			conditions: {},
			createdBy: admin.id,
		});
		const updated = await admin.client.automationRules.update({
			id: rule.id,
			name: "Edited",
			conditions: { query: "priority:none" },
			actions: [{ type: "add_comment", body: "Hello" }],
		});
		expect(updated).toMatchObject({
			name: "Edited",
			conditions: { query: "priority:none" },
			actions: [{ type: "add_comment", body: "Hello" }],
			trigger: { type: "item_created" },
		});
		expect(
			await admin.client.automationRules.setEnabled({
				id: rule.id,
				enabled: true,
			}),
		).toMatchObject({ enabled: true });
		await admin.client.automationRules.delete({ id: rule.id });
		expect(
			await admin.client.automationRules.find({ projectId: PROJECT }),
		).toEqual([]);
	});

	test("a rule naming things outside the project, or a broken search, is refused", async () => {
		await clearRules();
		const outsider = await createUser("stranger");
		const attempts = [
			{ actions: [{ type: "set_state" as const, stateId: "no-such-state" }] },
			{ actions: [{ type: "set_assignee" as const, userId: outsider.id }] },
			{
				actions: [{ type: "set_priority" as const, priority: "low" as const }],
				conditions: { query: "label:does-not-exist" },
			},
		];
		for (const attempt of attempts) {
			await expect(
				admin.client.automationRules.create({
					projectId: PROJECT,
					name: "Bad",
					trigger: { type: "item_created" },
					...attempt,
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		}
	});
});
