import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { generateNKeysBetween } from "fractional-indexing";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { allPages } = await import("../src/lib/pages");

const sql = new DB().sqlite;
const auth = new Auth();

const PROJECT = "PGS";
const ITEM_COUNT = 2000;
const COMMENT_COUNT = 500;
const MY_COUNT = 450;

let owner: { id: string; client: ReturnType<typeof clientFor> };
let workspaceId: string;
let openState: string;
let doneState: string;

function clientFor(token: string) {
	return createRouterClient(router, {
		context: {
			headers: new Headers({ cookie: `auth_session=${token}` }),
			ip: "198.51.100.60",
		},
	});
}

const key = (n: number) => `${PROJECT}-${n}`;
// Forty different days, so many items share a day and the id breaks ties.
const dueDateOf = (i: number) =>
	new Date(Date.UTC(2026, 0, 1 + (i % 40))).toISOString().slice(0, 10);
const DUE_BY = "2026-01-31";

// Records how many rows each page held, which is what bounds a response.
const counted =
	<Input, Result extends { items: unknown[] }>(
		call: (input: Input) => Promise<Result>,
		sizes: number[],
	) =>
	async (input: Input) => {
		const page = await call(input);
		sizes.push(page.items.length);
		return page;
	};

beforeAll(async () => {
	const { session, user } = await auth.signUp(
		"paging-owner@example.test",
		"Owner",
		"paging-owner",
		"correct-horse-battery",
	);
	owner = { id: user.id, client: clientFor(session.authSessionToken) };
	({ id: workspaceId } = await owner.client.workspace.create({
		name: "Paging tests",
	}));
	await owner.client.project.create({
		id: PROJECT,
		name: "Paging",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId,
	});
	const states = await owner.client.states.find({ projectId: PROJECT });
	openState = states.find((state) => state.group !== "completed")?.id ?? "";
	doneState = states.find((state) => state.group === "completed")?.id ?? "";

	// Inserted in bulk: creating 2,000 items one call at a time only slows the
	// test down, and reading them back is what's under test.
	const ranks = generateNKeysBetween(null, null, ITEM_COUNT);
	const now = Date.now();
	const rows = ranks.map((rank, i) => ({
		id: key(i + 1),
		assignee: i < MY_COUNT || i >= ITEM_COUNT - 10 ? owner.id : null,
		state: i >= ITEM_COUNT - 10 ? doneState : openState,
		title: `Item ${i + 1}`,
		description: "x".repeat(2000),
		type: "task",
		priority: "none",
		rank,
		workspaceId,
		projectId: PROJECT,
		// Several items share each time, so the id has to break ties.
		createdAt: now,
		updatedAt: now - Math.floor(i / 7),
		dueDate: dueDateOf(i),
	}));
	for (let i = 0; i < rows.length; i += 200) {
		await sql`INSERT INTO issue ${sql(rows.slice(i, i + 200))}`;
	}

	const comments = Array.from({ length: COMMENT_COUNT }, (_, i) => ({
		// Three comments share each time, so the id has to break ties.
		id: `comment-${String(i).padStart(4, "0")}`,
		issueId: key(1),
		authorId: owner.id,
		body: `Comment ${i + 1}`,
		createdAt: now + Math.floor(i / 3),
	}));
	for (let i = 0; i < comments.length; i += 200) {
		await sql`INSERT INTO comment ${sql(comments.slice(i, i + 200))}`;
	}
});

describe("a project's items", () => {
	test("come in bounded pages that reach every item in backlog order", async () => {
		const sizes: number[] = [];
		const items = await allPages(counted(owner.client.issues.find, sizes), {
			projectId: PROJECT,
		});

		expect(sizes).toEqual([500, 500, 500, 500]);
		expect(items.map((item) => item.id)).toEqual(
			Array.from({ length: ITEM_COUNT }, (_, i) => key(i + 1)),
		);
		expect(items[0]).not.toHaveProperty("description");
	});

	test("carry their labels on whichever page they land", async () => {
		const label = await owner.client.labels.create({
			projectId: PROJECT,
			name: "Late",
			color: "#112233",
		});
		await sql`INSERT INTO issue_label ${sql({
			issueId: key(1999),
			labelId: label.id,
		})}`;

		const items = await allPages(owner.client.issues.find, {
			projectId: PROJECT,
		});
		expect(items.find((item) => item.id === key(1999))?.labelIds).toEqual([
			label.id,
		]);
		expect(items.find((item) => item.id === key(1))?.labelIds).toEqual([]);
	});

	test("the last page says there is no next one", async () => {
		const first = await owner.client.issues.find({ projectId: PROJECT });
		const rankOf = async (n: number) =>
			(
				(await sql`SELECT rank FROM issue WHERE id = ${key(n)}`) as {
					rank: string;
				}[]
			)[0]?.rank ?? "";
		expect(first.next).toEqual({ rank: await rankOf(500), id: key(500) });

		const last = await owner.client.issues.find({
			projectId: PROJECT,
			after: { rank: await rankOf(1500), id: key(1500) },
		});
		expect(last.items.map((item) => item.id)).toEqual(
			Array.from({ length: 500 }, (_, i) => key(1501 + i)),
		);
		expect(last.next).toBeNull();
	});
});

describe("My work", () => {
	test("pages through every open item assigned to you, newest change first", async () => {
		const sizes: number[] = [];
		const items = await allPages(counted(owner.client.issues.findMine, sizes), {
			workspaceId,
		});

		expect(sizes).toEqual([200, 200, 50]);
		expect(items.map((item) => item.id)).toEqual(
			Array.from({ length: MY_COUNT }, (_, i) => key(i + 1)).sort((a, b) => {
				const n = (id: string) => Number(id.split("-")[1]);
				const age = Math.floor((n(a) - 1) / 7) - Math.floor((n(b) - 1) / 7);
				return age !== 0 ? age : a < b ? 1 : -1;
			}),
		);
	});
});

describe("My work due soon", () => {
	test("pages through every open item of yours due by a day, soonest first", async () => {
		const sizes: number[] = [];
		const items = await allPages(
			counted(owner.client.issues.findMyDue, sizes),
			{ workspaceId, dueBy: DUE_BY },
		);

		const expected = Array.from({ length: MY_COUNT }, (_, i) => i)
			.filter((i) => dueDateOf(i) <= DUE_BY)
			.map((i) => ({ id: key(i + 1), dueDate: dueDateOf(i) }))
			.sort((a, b) =>
				a.dueDate !== b.dueDate
					? a.dueDate < b.dueDate
						? -1
						: 1
					: a.id < b.id
						? -1
						: 1,
			)
			.map(({ id }) => id);
		expect(sizes).toEqual([200, expected.length - 200]);
		expect(items.map((item) => item.id)).toEqual(expected);
	});
});

describe("an item's comments", () => {
	test("come in bounded pages, oldest first, with every comment reached", async () => {
		const sizes: number[] = [];
		const comments = await allPages(
			counted(owner.client.comments.find, sizes),
			{ issueId: key(1) },
		);

		expect(sizes).toEqual([100, 100, 100, 100, 100]);
		expect(comments.map((comment) => comment.body)).toEqual(
			Array.from({ length: COMMENT_COUNT }, (_, i) => `Comment ${i + 1}`),
		);
	});

	test("carry their reactions on a later page", async () => {
		const page = await owner.client.comments.find({ issueId: key(1) });
		const second = await owner.client.comments.find({
			issueId: key(1),
			after: page.next ?? undefined,
		});
		const target = second.items[5];
		if (!target) throw new Error("Expected a second page");
		await owner.client.comments.setReaction({
			commentId: target.id,
			emoji: "👍",
			reacted: true,
		});

		const comments = await allPages(owner.client.comments.find, {
			issueId: key(1),
		});
		expect(
			comments.find((comment) => comment.id === target.id)?.reactions,
		).toMatchObject([{ emoji: "👍", count: 1, reacted: true }]);
		expect(
			comments.filter((comment) => comment.reactions.length > 0),
		).toHaveLength(1);
	});
});
