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

const WORKSPACE = "automation_relation_tests";
const PROJECT = "AUR";
const OTHER = "AUX";

const clientWith = (headers: Headers) =>
	createRouterClient(router, { context: { headers, ip: "198.51.100.41" } });

async function createUser(name: string) {
	const displayName = `arel-${name}`;
	const { session, user } = await auth.signUp(
		`${displayName}@example.test`,
		`Arel ${name}`,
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

let admin: Awaited<ReturnType<typeof createUser>>;
let states: Record<string, string>;
let otherStates: Record<string, string>;

const settle = () => eventBus.drain();

async function newItem(
	title: string,
	options: { parentId?: string; state?: string; projectId?: string } = {},
) {
	const projectId = options.projectId ?? PROJECT;
	const item = await admin.client.issue.create({
		title,
		description: "",
		state:
			options.state ??
			((projectId === PROJECT ? states.Todo : otherStates.Todo) as string),
		workspaceId: WORKSPACE,
		projectId,
		parentId: options.parentId,
	});
	await settle();
	return item.id;
}

async function blocks(blocker: string, blocked: string) {
	await admin.client.issueRelations.add({
		issueId: blocker,
		relatedId: blocked,
		kind: "blocks",
	});
	await settle();
}

async function move(id: string, state: string) {
	await admin.client.issue.update({ id, state });
	await settle();
}

const item = async (id: string) =>
	(await sql`SELECT * FROM issue WHERE id = ${id}`)[0] as {
		state: string;
		priority: string;
	};

const runsOf = async (ruleId: string) =>
	(await admin.client.automationRules.runs({ projectId: PROJECT, ruleId }))
		.items;

async function clearRules() {
	await settle();
	await sql`DELETE FROM automation_rule WHERE projectId IN (${PROJECT}, ${OTHER})`;
}

/** "Complete the parent when all sub-items are done", as the editor will offer it. */
const completeParent = () =>
	admin.client.automationRules.create({
		projectId: PROJECT,
		name: "Complete the parent",
		trigger: { type: "sub_item_state_changed" },
		conditions: { relations: [{ type: "all_sub_items_completed" }] },
		actions: [{ type: "set_state", stateId: states.Done as string }],
	});

beforeAll(async () => {
	admin = await createUser("admin");
	await admin.client.workspace.create({ name: "Automation relation tests" });
	for (const [id, name] of [
		[PROJECT, "Relations"],
		[OTHER, "Elsewhere"],
	]) {
		await admin.client.project.create({
			id: id as string,
			name: name as string,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	const byName = async (projectId: string) =>
		Object.fromEntries(
			(await admin.client.states.find({ projectId })).map((state) => [
				state.name,
				state.id,
			]),
		);
	states = await byName(PROJECT);
	otherStates = await byName(OTHER);
	await settle();
});

describe("rules across parents and sub-items", () => {
	test("completing the last open sub-item completes the parent, and the parent's timeline names the rule", async () => {
		await clearRules();
		const rule = await completeParent();
		const parent = await newItem("Parent");
		const first = await newItem("First sub-item", { parentId: parent });
		const last = await newItem("Last sub-item", { parentId: parent });

		await move(first, states.Done as string);
		expect((await item(parent)).state).toBe(states.Todo as string);
		// The rule ran for the parent but its conditions didn't hold: no run.
		expect(await runsOf(rule.id)).toHaveLength(0);

		await move(last, states.Done as string);
		expect((await item(parent)).state).toBe(states.Done as string);
		const timeline = await admin.client.activity.findForIssue({
			issueId: parent,
		});
		const moved = timeline.find((entry) => entry.action === "status_changed");
		expect(moved).toMatchObject({
			actorName: "Automation: Complete the parent",
			newValue: states.Done,
		});
		expect(await runsOf(rule.id)).toMatchObject([
			{ issueId: parent, outcome: "success", depth: 1, note: null },
		]);
	});

	test("the first sub-item to start starts its parent", async () => {
		await clearRules();
		await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Start the parent",
			trigger: { type: "state_changed", toStateId: states["In Progress"] },
			actions: [
				{
					type: "set_state",
					stateId: states["In Progress"] as string,
					target: "parent",
				},
			],
		});
		const parent = await newItem("Parent to start");
		const first = await newItem("Starts first", { parentId: parent });
		await newItem("Starts later", { parentId: parent });

		await move(first, states["In Progress"] as string);
		expect((await item(parent)).state).toBe(states["In Progress"] as string);
	});

	test(`completing parents climbs at most ${MAX_AUTOMATION_DEPTH} levels`, async () => {
		await clearRules();
		const rule = await completeParent();
		// A leaf under MAX_AUTOMATION_DEPTH + 1 ancestors.
		const chain = [await newItem("Level 0")];
		for (let n = 1; n <= MAX_AUTOMATION_DEPTH + 1; n++) {
			chain.push(
				await newItem(`Level ${n}`, { parentId: chain[n - 1] as string }),
			);
		}
		await move(chain.at(-1) as string, states.Done as string);

		// Each ancestor up to MAX_AUTOMATION_DEPTH levels above the leaf is done,
		// by the same rule climbing one level at a time.
		for (let n = 1; n <= MAX_AUTOMATION_DEPTH; n++) {
			expect((await item(chain[n] as string)).state).toBe(
				states.Done as string,
			);
		}
		expect((await item(chain[0] as string)).state).toBe(states.Todo as string);
		const runs = await runsOf(rule.id);
		expect(runs.find((run) => run.issueId === chain[0])).toMatchObject({
			outcome: "skipped",
			depth: MAX_AUTOMATION_DEPTH + 1,
		});
	});
});

describe("rules across blockers", () => {
	test("a blocked item moves to Todo when its last open blocker completes", async () => {
		await clearRules();
		const rule = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Unblock",
			trigger: { type: "blocker_completed" },
			conditions: { relations: [{ type: "no_open_blocker" }] },
			actions: [{ type: "set_state", stateId: states.Todo as string }],
		});
		const blocked = await newItem("Blocked", { state: states.Backlog });
		const first = await newItem("First blocker");
		const second = await newItem("Second blocker");
		await blocks(first, blocked);
		await blocks(second, blocked);

		await move(first, states.Done as string);
		expect((await item(blocked)).state).toBe(states.Backlog as string);

		await move(second, states.Done as string);
		expect((await item(blocked)).state).toBe(states.Todo as string);
		expect(await runsOf(rule.id)).toMatchObject([
			{ issueId: blocked, outcome: "success" },
		]);
	});

	test("an item in another project is skipped and noted in the run", async () => {
		await clearRules();
		const rule = await admin.client.automationRules.create({
			projectId: PROJECT,
			name: "Raise what it blocks",
			trigger: { type: "state_changed", toStateId: states.Done },
			actions: [
				{ type: "set_priority", priority: "high", target: "blocked_items" },
			],
		});
		const blocker = await newItem("Cross-project blocker");
		const here = await newItem("Blocked here");
		const there = await newItem("Blocked there", { projectId: OTHER });
		await blocks(blocker, here);
		await blocks(blocker, there);

		await move(blocker, states.Done as string);
		expect((await item(here)).priority).toBe("high");
		expect((await item(there)).priority).toBe("none");
		expect(await runsOf(rule.id)).toMatchObject([
			{
				issueId: blocker,
				outcome: "success",
				note: "Skipped 1 item in another project: a rule only changes its own project's items.",
			},
		]);
	});
});

describe("saving rules", () => {
	test("refuses an unknown target and a state from another project", async () => {
		await clearRules();
		const save = (rule: object) =>
			admin.client.automationRules.create({
				projectId: PROJECT,
				name: "Bad",
				...rule,
			} as Parameters<typeof admin.client.automationRules.create>[0]);
		await expect(
			save({
				trigger: { type: "blocker_completed" },
				actions: [
					{ type: "set_priority", priority: "high", target: "cousins" },
				],
			}),
		).rejects.toThrow();
		await expect(
			save({
				trigger: {
					type: "sub_item_state_changed",
					toStateId: otherStates.Done,
				},
				actions: [{ type: "set_priority", priority: "high" }],
			}),
		).rejects.toThrow("must belong to the project");
	});
});
