import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "resolution_tests";
const PROJECT = "RES";
const OTHER_PROJECT = "RSO";

async function createUser(name: string) {
	const { session, user } = await auth.signUp(
		`res-${name}@example.test`,
		name,
		`res-${name}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.21" },
		}),
	};
}

type Client = Awaited<ReturnType<typeof createUser>>["client"];
let admin: Client;
let stateId: Record<string, string>;

const resolutionNamed = async (projectId: string, name: string) => {
	const found = (await admin.resolutions.find({ projectId })).find(
		(resolution) => resolution.name === name,
	);
	if (!found) throw new Error(`No resolution ${name}`);
	return found.id;
};

const resolutionOf = async (issueId: string) =>
	(await admin.issue.find({ issueId })).resolutionId;

const newItem = (title: string, state = stateId.Todo as string) =>
	admin.issue.create({
		title,
		description: "",
		state,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});

beforeAll(async () => {
	admin = (await createUser("admin")).client;
	await admin.workspace.create({ name: "Resolution tests" });
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await admin.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "public",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	const cancelled = await admin.state.create({
		projectId: PROJECT,
		name: "Cancelled",
		color: "#ef4444",
		group: "cancelled",
	});
	const states = await admin.states.find({ projectId: PROJECT });
	stateId = Object.fromEntries(states.map((state) => [state.name, state.id]));
	expect(stateId.Cancelled).toBe(cancelled.id);
});

describe("a project's resolutions", () => {
	test("a new project starts with the four defaults, in order", async () => {
		const resolutions = await admin.resolutions.find({ projectId: PROJECT });
		expect(resolutions.map((resolution) => resolution.name)).toEqual([
			"Done",
			"Won't do",
			"Duplicate",
			"Cannot reproduce",
		]);
	});

	test("names are unique in a project, ignoring case", async () => {
		await expect(
			admin.resolutions.create({ projectId: PROJECT, name: "duplicate" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	test("deleting one gives its items the chosen one", async () => {
		const obsolete = await admin.resolutions.create({
			projectId: PROJECT,
			name: "Obsolete",
		});
		const item = await newItem("Old idea");
		await admin.issue.update({
			id: item.id,
			state: stateId.Cancelled,
			resolutionId: obsolete.id,
		});
		const wontDo = await resolutionNamed(PROJECT, "Won't do");
		await admin.resolutions.delete({
			id: obsolete.id,
			moveToResolutionId: wontDo,
		});
		expect(await resolutionOf(item.id)).toBe(wontDo);
	});
});

describe("closing and reopening a work item", () => {
	test("completing an item gives it the first resolution", async () => {
		const item = await newItem("Ship it");
		expect(item.resolutionId).toBeNull();
		await admin.issue.update({ id: item.id, state: stateId.Done });
		expect(await resolutionOf(item.id)).toBe(
			await resolutionNamed(PROJECT, "Done"),
		);
	});

	test("cancelling takes the chosen resolution, and reopening clears it", async () => {
		const item = await newItem("Maybe later");
		const wontDo = await resolutionNamed(PROJECT, "Won't do");
		const updated = await admin.issue.update({
			id: item.id,
			state: stateId.Cancelled,
			resolutionId: wontDo,
		});
		expect(updated.resolutionId).toBe(wontDo);

		await admin.issue.update({ id: item.id, state: stateId.Todo });
		expect(await resolutionOf(item.id)).toBeNull();
	});

	test("a closed item's resolution can be changed on its own", async () => {
		const item = await newItem("Done twice");
		await admin.issue.update({ id: item.id, state: stateId.Done });
		const duplicate = await resolutionNamed(PROJECT, "Duplicate");
		await admin.issue.update({ id: item.id, resolutionId: duplicate });
		expect(await resolutionOf(item.id)).toBe(duplicate);
	});

	test("a chosen resolution is logged by name, the default one isn't", async () => {
		const resolutionLog = async (issueId: string) =>
			(await admin.activity.findForIssue({ issueId }))
				.filter((entry) => entry.field === "resolution")
				.map((entry) => [entry.action, entry.oldValue, entry.newValue]);

		const item = await newItem("Logged");
		await admin.issue.update({ id: item.id, state: stateId.Done });
		expect(await resolutionLog(item.id)).toEqual([]);

		const duplicate = await resolutionNamed(PROJECT, "Duplicate");
		await admin.issue.update({ id: item.id, resolutionId: duplicate });
		// Choosing the one it already has changes nothing.
		await admin.issue.update({ id: item.id, resolutionId: duplicate });
		expect(await resolutionLog(item.id)).toEqual([
			["issue.updated", "Done", "Duplicate"],
		]);

		const cancelled = await newItem("Logged on closing");
		await admin.issue.update({
			id: cancelled.id,
			state: stateId.Cancelled,
			resolutionId: await resolutionNamed(PROJECT, "Won't do"),
		});
		const log = (await admin.activity.findForIssue({ issueId: cancelled.id }))
			.filter((entry) => entry.action !== "created")
			.map((entry) => [entry.action, entry.field, entry.newValue]);
		expect(log).toEqual([
			["status_changed", "status", stateId.Cancelled as string],
			["issue.updated", "resolution", "Won't do"],
		]);
	});

	test("an open item can't take a resolution", async () => {
		const item = await newItem("Still open");
		await expect(
			admin.issue.update({
				id: item.id,
				resolutionId: await resolutionNamed(PROJECT, "Done"),
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	test("another project's resolution is refused", async () => {
		const item = await newItem("Wrong list");
		await expect(
			admin.issue.update({
				id: item.id,
				state: stateId.Done,
				resolutionId: await resolutionNamed(OTHER_PROJECT, "Done"),
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(await resolutionOf(item.id)).toBeNull();
	});

	test("an item marked as a duplicate is closed as one by default", async () => {
		const original = await newItem("The original");
		const copy = await newItem("The copy");
		await admin.issueRelations.add({
			issueId: copy.id,
			relatedId: original.id,
			kind: "duplicates",
		});
		await admin.issue.update({ id: copy.id, state: stateId.Cancelled });
		expect(await resolutionOf(copy.id)).toBe(
			await resolutionNamed(PROJECT, "Duplicate"),
		);
	});

	test("an item created in a closed state gets the default", async () => {
		const item = await newItem("Born done", stateId.Done);
		expect(await resolutionOf(item.id)).toBe(
			await resolutionNamed(PROJECT, "Done"),
		);
	});

	test("a state that stops being closed takes its items' resolutions away", async () => {
		const state = await admin.state.create({
			projectId: PROJECT,
			name: "Shipped",
			color: "#22c55e",
			group: "completed",
		});
		const item = await newItem("Shipped thing", state.id);
		expect(await resolutionOf(item.id)).not.toBeNull();
		await admin.state.update({ id: state.id, group: "started" });
		expect(await resolutionOf(item.id)).toBeNull();
		await admin.state.update({ id: state.id, group: "completed" });
		expect(await resolutionOf(item.id)).toBe(
			await resolutionNamed(PROJECT, "Done"),
		);
	});

	test("moving to another project keeps the resolution of the same name", async () => {
		const item = await newItem("Moving on");
		await admin.issue.update({
			id: item.id,
			state: stateId.Done,
			resolutionId: await resolutionNamed(PROJECT, "Cannot reproduce"),
		});
		const moved = await admin.issue.move({
			id: item.id,
			projectId: OTHER_PROJECT,
		});
		expect(await resolutionOf(moved.id)).toBe(
			await resolutionNamed(OTHER_PROJECT, "Cannot reproduce"),
		);
	});
});

describe("closing many work items at once", () => {
	test("a bulk move takes the chosen resolution, even from another closed state", async () => {
		const open = await newItem("Bulk open");
		const done = await newItem("Bulk done");
		await admin.issue.update({ id: done.id, state: stateId.Done });
		const wontDo = await resolutionNamed(PROJECT, "Won't do");
		const { updated } = await admin.issues.bulkUpdate({
			projectId: PROJECT,
			ids: [open.id, done.id],
			state: stateId.Cancelled,
			resolutionId: wontDo,
		});
		expect(updated).toBe(2);
		expect(await resolutionOf(open.id)).toBe(wontDo);
		expect(await resolutionOf(done.id)).toBe(wontDo);
	});

	test("without one, the default still applies", async () => {
		const item = await newItem("Bulk default");
		await admin.issues.bulkUpdate({
			projectId: PROJECT,
			ids: [item.id],
			state: stateId.Cancelled,
		});
		expect(await resolutionOf(item.id)).toBe(
			await resolutionNamed(PROJECT, "Done"),
		);
	});

	test("an open target or another project's resolution is refused", async () => {
		const item = await newItem("Bulk refused");
		await expect(
			admin.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [item.id],
				state: stateId.Todo,
				resolutionId: await resolutionNamed(PROJECT, "Done"),
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			admin.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [item.id],
				state: stateId.Cancelled,
				resolutionId: await resolutionNamed(OTHER_PROJECT, "Done"),
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(await resolutionOf(item.id)).toBeNull();
	});
});

describe("searching by resolution", () => {
	test("resolution: finds closed items by name, and none finds open ones", async () => {
		const item = await newItem("Searchable duplicate");
		await admin.issue.update({
			id: item.id,
			state: stateId.Cancelled,
			resolutionId: await resolutionNamed(PROJECT, "Duplicate"),
		});
		const search = (query: string) =>
			admin.issues.search({ workspaceId: WORKSPACE, query });

		const found = await search("resolution:Duplicate searchable");
		expect(found.map((issue) => issue.id)).toEqual([item.id]);

		await admin.issue.update({ id: item.id, state: stateId.Todo });
		expect(await search("resolution:Duplicate searchable")).toHaveLength(0);
		expect(
			(await search("resolution:none searchable")).map((issue) => issue.id),
		).toEqual([item.id]);
	});

	test("an unknown resolution is reported", async () => {
		await expect(
			admin.issues.search({ workspaceId: WORKSPACE, query: "resolution:Nope" }),
		).rejects.toThrow(/resolution named “Nope”/);
	});
});

test("the database never holds an open item with a resolution", async () => {
	const [row] = (await sql`
		SELECT COUNT(*) AS count FROM issue
		JOIN state ON state.id = issue.state
		WHERE issue.resolutionId IS NOT NULL
			AND state."group" NOT IN ('completed', 'cancelled')
	`) as { count: number }[];
	expect(row?.count).toBe(0);
});
