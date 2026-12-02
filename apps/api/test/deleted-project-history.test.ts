import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { Migrator } = await import("@smelp/migrate");
const { router } = await import("../src/router");
const { eventBus } = await import("@smelp/events");

const sql = new DB().sqlite;
const auth = new Auth();

const OLD_WORKSPACE = "reuse_old";
const NEW_WORKSPACE = "reuse_new";
const KEY = "REU";
const ITEM = `${KEY}-1`;
const OLD_TITLE = "Old private plans";
const NEW_TITLE = "Fresh start";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`reuse-${name}-${userCount}@example.test`,
		name,
		`reuse-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.11" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

function day(offset: number) {
	const date = new Date();
	date.setUTCDate(date.getUTCDate() + offset);
	return date.toISOString().slice(0, 10);
}

// Events are written by a subscriber after the call returns.
async function waitForLog(entityId: string, action: string) {
	await eventBus.drain();
	const [row] = await sql`
		SELECT COUNT(*) AS count FROM activity_logs
		WHERE entityId = ${entityId} AND action = ${action}
	`;
	if (row.count === 0) {
		throw new Error(`The ${action} event for ${entityId} never arrived`);
	}
}

async function createProjectWithItem(
	user: User,
	workspaceId: string,
	title: string,
) {
	await user.client.project.create({
		id: KEY,
		name: `Project ${KEY}`,
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId,
	});
	const [state] = await user.client.states.find({ projectId: KEY });
	if (!state) throw new Error("Expected a state");
	const issue = await user.client.issue.create({
		title,
		description: "",
		state: state.id,
		workspaceId,
		projectId: KEY,
	});
	await waitForLog(issue.id, "created");
	return issue;
}

let oldOwner: User;
let newOwner: User;
let instanceAdmin: User;
let cycleId: string;

beforeAll(async () => {
	oldOwner = await createUser("old");
	newOwner = await createUser("new");
	instanceAdmin = await createUser("admin");
	await sql`UPDATE auth_user SET role = 'admin' WHERE id = ${instanceAdmin.id}`;

	await oldOwner.client.workspace.create({ name: "Reuse old" });
	await newOwner.client.workspace.create({ name: "Reuse new" });

	const old = await createProjectWithItem(oldOwner, OLD_WORKSPACE, OLD_TITLE);
	await oldOwner.client.issue.update({ id: old.id, title: `${OLD_TITLE} v2` });
	// Logged before cycle changes carried ids, so only the name says which cycle.
	await sql`INSERT INTO activity_logs ${sql({
		id: crypto.randomUUID(),
		workspaceId: OLD_WORKSPACE,
		entityType: "issue",
		entityId: old.id,
		action: "issue.updated",
		actorId: oldOwner.id,
		field: "cycle",
		oldValue: "Sprint",
		newValue: null,
		metadata: JSON.stringify({ field: "cycle" }),
		createdAt: Date.parse(`${day(-2)}T12:00:00Z`),
	})}`;
	await waitForLog(old.id, "issue.updated");
	await oldOwner.client.project.delete({ projectId: KEY });
	await waitForLog(KEY, "project.deleted");

	const fresh = await createProjectWithItem(newOwner, NEW_WORKSPACE, NEW_TITLE);
	expect(fresh.id).toBe(ITEM);
	const cycle = await newOwner.client.cycles.create({
		projectId: KEY,
		name: "Sprint",
		startDate: day(-3),
		endDate: day(3),
	});
	cycleId = cycle.id;
});

describe("a project key used again after a delete", () => {
	test("the new work item's timeline has only its own events", async () => {
		const activity = await newOwner.client.activity.findForIssue({
			issueId: ITEM,
		});
		expect(activity.map((entry) => entry.action)).toEqual(["created"]);
		expect(JSON.stringify(activity)).not.toContain(OLD_TITLE);
	});

	test("the new cycle's burn-up ignores the old item's history", async () => {
		const burnup = await newOwner.client.cycles.burnup({ id: cycleId });
		expect(burnup.days.map((entry) => entry.scope)).toEqual([0, 0, 0, 0]);
	});

	test("neither workspace feed mixes the two projects", async () => {
		const oldFeed = await instanceAdmin.client.activity.findWorkspace({
			workspaceId: OLD_WORKSPACE,
		});
		const oldEvents = oldFeed.events.filter(
			(event) => event.type !== "project.deleted",
		);
		expect(JSON.stringify(oldEvents)).not.toContain(KEY);

		const newFeed = await newOwner.client.activity.findWorkspace({
			workspaceId: NEW_WORKSPACE,
		});
		expect(JSON.stringify(newFeed)).not.toContain(OLD_TITLE);
	});

	test("the old workspace still shows that the project was deleted", async () => {
		const { events } = await oldOwner.client.activity.findWorkspace({
			workspaceId: OLD_WORKSPACE,
		});
		expect(events.map((event) => event.type)).toContain("project.deleted");
	});
});

describe("the migration for events left by earlier deletes", () => {
	const MIGRATION = "1795987986043_purge_deleted_project_activity.sql";

	async function log(
		workspaceId: string,
		entityType: string,
		entityId: string,
		action: string,
		metadata: Record<string, unknown> = {},
	) {
		const id = crypto.randomUUID();
		await sql`INSERT INTO activity_logs ${sql({
			id,
			workspaceId,
			entityType,
			entityId,
			action,
			actorId: oldOwner.id,
			field: null,
			oldValue: null,
			newValue: null,
			metadata: JSON.stringify(metadata),
			createdAt: Date.now(),
		})}`;
		return id;
	}

	test("removes them and keeps live projects' events and the delete record", async () => {
		const leftover = [
			await log(OLD_WORKSPACE, "issue", ITEM, "created"),
			await log(OLD_WORKSPACE, "project", KEY, "project.created"),
			await log(OLD_WORKSPACE, "comment", crypto.randomUUID(), "commented", {
				issueId: ITEM,
			}),
			await log(OLD_WORKSPACE, "state", crypto.randomUUID(), "state.created", {
				projectId: "GONE",
			}),
		];
		const kept = [
			await log(OLD_WORKSPACE, "project", "GONE", "project.deleted", {
				projectId: "GONE",
			}),
			await log(NEW_WORKSPACE, "issue", ITEM, "issue.updated", {
				projectId: KEY,
			}),
			await log(NEW_WORKSPACE, "workspace", "", "workspace.created"),
		];

		const folder = mkdtempSync(path.join(tmpdir(), "smelp-purge-"));
		try {
			const text = readFileSync(
				path.join(import.meta.dir, "../../../migrations", MIGRATION),
				"utf8",
			);
			// setup.ts already ran it, and the migrator skips a file it has seen.
			writeFileSync(path.join(folder, MIGRATION), `${text}\n-- again\n`);
			await new Migrator(folder).up();
		} finally {
			rmSync(folder, { recursive: true });
		}

		const ids = [...leftover, ...kept];
		const rows = (await sql`
			SELECT id FROM activity_logs WHERE id IN ${sql(ids)}
		`) as { id: string }[];
		// The kept rows are made up, and would show in the other tests' timelines.
		await sql`DELETE FROM activity_logs WHERE id IN ${sql(kept)}`;
		expect(rows.map((row) => row.id).sort()).toEqual([...kept].sort());
	});
});
