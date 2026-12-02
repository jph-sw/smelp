import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { createRouterClient } from "@orpc/server";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { MAX_RANK_LENGTH, moveRank } = await import("../src/lib/rank");
const { router } = await import("../src/router");

const sql = new DB().sqlite;

const auth = new Auth();

const PROJECT = "RNK";
const OTHER_PROJECT = "RNO";

async function createUser(name: string) {
	const { session, user } = await auth.signUp(
		`rank-${name}@example.test`,
		name,
		`rank-${name}`,
		"correct-horse-battery",
	);
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: {
				headers: new Headers({
					cookie: `auth_session=${session.authSessionToken}`,
				}),
				ip: "198.51.100.40",
			},
		}),
	};
}

let owner: Awaited<ReturnType<typeof createUser>>;
let workspaceId: string;
const states: Record<string, string[]> = {};

beforeAll(async () => {
	owner = await createUser("owner");
	({ id: workspaceId } = await owner.client.workspace.create({
		name: "Rank tests",
	}));
	for (const id of [PROJECT, OTHER_PROJECT]) {
		await owner.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId,
		});
		states[id] = (await owner.client.states.find({ projectId: id })).map(
			(state) => state.id,
		);
	}
});

const create = async (title: string, projectId = PROJECT) =>
	(
		await owner.client.issue.create({
			title,
			description: "",
			state: states[projectId]?.[0] ?? "",
			workspaceId,
			projectId,
		})
	).id;

const order = async (projectId = PROJECT) =>
	(await owner.client.issues.find({ projectId })).items.map(
		(issue) => issue.title,
	);

const expectBadRequest = (call: Promise<unknown>) =>
	expect(call).rejects.toMatchObject({ code: "BAD_REQUEST" });

describe("backlog order", () => {
	let backlogCount = 0;

	// A project of its own holding A, B and C, in that order.
	async function backlog() {
		backlogCount += 1;
		const projectId = `BL${String.fromCharCode(64 + backlogCount)}`;
		await owner.client.project.create({
			id: projectId,
			name: `Backlog ${projectId}`,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId,
		});
		states[projectId] = (await owner.client.states.find({ projectId })).map(
			(state) => state.id,
		);
		return {
			a: await create("A", projectId),
			b: await create("B", projectId),
			c: await create("C", projectId),
			stateIds: states[projectId] ?? [],
			order: () => order(projectId),
		};
	}

	test("new items go to the bottom, in the order they were made", async () => {
		const { order } = await backlog();
		expect(await order()).toEqual(["A", "B", "C"]);
	});

	test("moving an item after another puts it between that one and the next", async () => {
		const { a, c, order } = await backlog();
		const before = await owner.client.issue.find({ issueId: c });
		const moved = await owner.client.issue.update({ id: c, after: a });
		expect(await order()).toEqual(["A", "C", "B"]);
		expect(moved.updatedAt).toBe(before.updatedAt);
		expect(moved.updatedBy).toBe(before.updatedBy);
	});

	test("editing either neighbour keeps the order", async () => {
		const { a, b, c, stateIds, order } = await backlog();
		await owner.client.issue.update({ id: c, after: a });
		await owner.client.issue.update({ id: a, title: "A edited" });
		await owner.client.issue.update({ id: b, state: stateIds[1] ?? "" });
		expect(await order()).toEqual(["A edited", "C", "B"]);
	});

	test("before the first item puts it on top", async () => {
		const { a, b, order } = await backlog();
		await owner.client.issue.update({ id: b, before: a });
		expect(await order()).toEqual(["B", "A", "C"]);
	});

	test("a move together with another change does both", async () => {
		const { b, c, stateIds, order } = await backlog();
		await owner.client.issue.update({
			id: b,
			after: c,
			state: stateIds[2] ?? "",
		});
		expect(await order()).toEqual(["A", "C", "B"]);
		const moved = await owner.client.issue.find({ issueId: b });
		expect(moved.state).toBe(stateIds[2] ?? "");
	});

	test("an item moves only next to another item of its project", async () => {
		const { a, b, c, order } = await backlog();
		const elsewhere = await create("Elsewhere", OTHER_PROJECT);
		await expectBadRequest(owner.client.issue.update({ id: a, after: a }));
		await expectBadRequest(
			owner.client.issue.update({ id: a, after: elsewhere }),
		);
		await expectBadRequest(
			owner.client.issue.update({ id: a, before: b, after: c }),
		);
		await expectBadRequest(
			owner.client.issue.update({
				id: a,
				after: elsewhere,
				title: "Not saved",
			}),
		);
		expect(await order()).toEqual(["A", "B", "C"]);
	});
});

describe("items that share a rank", () => {
	test("an item still moves between them", async () => {
		const x = await create("X", OTHER_PROJECT);
		const y = await create("Y", OTHER_PROJECT);
		const z = await create("Z", OTHER_PROJECT);
		await sql`UPDATE issue SET rank = 'a0' WHERE id IN (${x}, ${y})`;
		const titles = async () =>
			(await order(OTHER_PROJECT)).filter((title) => title.length === 1);
		expect(await titles()).toEqual(["X", "Y", "Z"]);

		await owner.client.issue.update({ id: z, after: x });
		expect(await titles()).toEqual(["X", "Z", "Y"]);
	});

	test("moving one of three tied items after another preserves the tie order", async () => {
		await owner.client.project.create({
			id: "TIE",
			name: "Ties",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId,
		});
		const [stateId = ""] = (
			await owner.client.states.find({ projectId: "TIE" })
		).map((state) => state.id);
		const make = async (title: string) =>
			(
				await owner.client.issue.create({
					title,
					description: "",
					state: stateId,
					workspaceId,
					projectId: "TIE",
				})
			).id;
		const t1 = await make("T1");
		const t2 = await make("T2");
		const t3 = await make("T3");
		await sql`UPDATE issue SET rank = 'a0' WHERE id IN (${t1}, ${t2}, ${t3})`;
		expect(await order("TIE")).toEqual(["T1", "T2", "T3"]);

		await owner.client.issue.update({ id: t1, after: t2 });
		expect(await order("TIE")).toEqual(["T2", "T1", "T3"]);
	});
});

describe("neighbour-only reads at scale", () => {
	const BIG_PROJECT = "BIG";
	const ITEM_COUNT = 5000;

	beforeAll(async () => {
		await owner.client.project.create({
			id: BIG_PROJECT,
			name: "Big project",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId,
		});
		const [stateId = ""] = (
			await owner.client.states.find({ projectId: BIG_PROJECT })
		).map((state) => state.id);
		const ranks = generateNKeysBetween(null, null, ITEM_COUNT);
		const now = Date.now();
		const rows = ranks.map((rank, index) => [
			`${BIG_PROJECT}-${String(index + 1).padStart(4, "0")}`,
			`Item ${index + 1}`,
			rank,
		]);
		await sql`
			INSERT INTO issue (
				id, assignee, state, title, description, type, priority,
				parentId, moduleId, cycleId, dueDate, estimate, rank,
				workspaceId, projectId, createdAt, updatedAt, createdBy, updatedBy
			)
			SELECT
				json_extract(value, '$[0]'),
				NULL,
				${stateId},
				json_extract(value, '$[1]'),
				'',
				'task',
				'none',
				NULL,
				NULL,
				NULL,
				NULL,
				NULL,
				json_extract(value, '$[2]'),
				${workspaceId},
				${BIG_PROJECT},
				${now},
				${now},
				${owner.id},
				${owner.id}
			FROM json_each(${JSON.stringify(rows)})
		`;
	});

	test("moving an item in a 5,000-item project reads only the anchor and neighbour via issue_project_rank", async () => {
		const traceMove = async (
			id: string,
			placement: { before: string } | { after: string },
		) => {
			const selectQueries: { text: string; rows: number; plan: string[] }[] =
				[];
			await sql.begin("IMMEDIATE", async (tx) => {
				const tracked = async (
					strings: TemplateStringsArray,
					...values: unknown[]
				) => {
					const text = strings.join("?").replace(/\s+/g, " ").trim();
					const result = await tx(strings, ...values);
					if (text.toUpperCase().startsWith("SELECT")) {
						const planRows = (await tx(
							Object.assign(
								[`EXPLAIN QUERY PLAN ${strings[0]}`, ...strings.slice(1)],
								{
									raw: [
										`EXPLAIN QUERY PLAN ${strings.raw[0]}`,
										...strings.raw.slice(1),
									],
								},
							) as unknown as TemplateStringsArray,
							...values,
						)) as { detail: string }[];
						selectQueries.push({
							text,
							rows: Array.isArray(result) ? result.length : 0,
							plan: planRows.map((row) => row.detail),
						});
					}
					return result;
				};
				await moveRank(tracked, { id, projectId: BIG_PROJECT }, placement);
			});
			return selectQueries;
		};

		const afterQueries = await traceMove("BIG-0100", { after: "BIG-2500" });
		expect(afterQueries.reduce((sum, query) => sum + query.rows, 0)).toBe(2);
		expect(
			afterQueries[1]?.plan.some((line) => line.includes("issue_project_rank")),
		).toBe(true);

		const beforeQueries = await traceMove("BIG-4900", { before: "BIG-2500" });
		expect(beforeQueries.reduce((sum, query) => sum + query.rows, 0)).toBe(2);
		expect(
			beforeQueries[1]?.plan.some((line) =>
				line.includes("issue_project_rank"),
			),
		).toBe(true);

		// Boundary moves (before first / after last) read only the anchor (1 row).
		const topQueries = await traceMove("BIG-4000", { before: "BIG-0001" });
		expect(topQueries.reduce((sum, query) => sum + query.rows, 0)).toBe(1);

		const bottomQueries = await traceMove("BIG-0002", { after: "BIG-5000" });
		expect(bottomQueries.reduce((sum, query) => sum + query.rows, 0)).toBe(1);

		// End-to-end API update places the item right between its neighbours.
		await owner.client.issue.update({ id: "BIG-0500", after: "BIG-3000" });
		const ordered = (await sql`
				SELECT id FROM issue WHERE projectId = ${BIG_PROJECT} ORDER BY rank, id
			`) as { id: string }[];
		expect(ordered).toHaveLength(ITEM_COUNT);
		const anchorPos = ordered.findIndex((row) => row.id === "BIG-3000");
		expect(ordered[anchorPos + 1]?.id).toBe("BIG-0500");
		expect(ordered[anchorPos + 2]?.id).toBe("BIG-3001");
	});
});

describe("rebalancing", () => {
	test("ranks stay short after many moves between the same two items", async () => {
		const REB_PROJECT = "REB";
		await owner.client.project.create({
			id: REB_PROJECT,
			name: "Rebalance project",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId,
		});
		const [stateId = ""] = (
			await owner.client.states.find({ projectId: REB_PROJECT })
		).map((state) => state.id);
		const make = async (title: string) =>
			(
				await owner.client.issue.create({
					title,
					description: "",
					state: stateId,
					workspaceId,
					projectId: REB_PROJECT,
				})
			).id;

		const head = await make("Head");
		const a = await make("A");
		const c = await make("C");
		const d = await make("D");
		const b = await make("B");
		const tail = await make("Tail");

		let sawRebalance = false;
		let previousMax = 0;

		// Repeatedly alternate C and D into the gap between A and B.
		for (let step = 0; step < 200; step++) {
			const placement =
				step < 100
					? step % 2 === 0
						? { id: d, after: a }
						: { id: c, after: a }
					: step % 2 === 0
						? { id: c, before: b }
						: { id: d, before: b };
			const expectedBetween = step % 2 === 0 ? ["D", "C"] : ["C", "D"];
			await owner.client.issue.update(placement);
			const titles = await order(REB_PROJECT);
			expect(titles).toEqual(["Head", "A", ...expectedBetween, "B", "Tail"]);

			const ranks = (
				(await sql`
					SELECT rank FROM issue WHERE projectId = ${REB_PROJECT}
				`) as { rank: string }[]
			).map((row) => row.rank);
			const maxLength = Math.max(...ranks.map((rank) => rank.length));
			expect(maxLength).toBeLessThanOrEqual(MAX_RANK_LENGTH);
			if (previousMax > 4 && maxLength <= 4) {
				sawRebalance = true;
			}
			previousMax = maxLength;
		}

		expect(sawRebalance).toBe(true);

		// Direct moveRank call returns the rebalanced rank when threshold is crossed.
		const tooLong = `a0${"f".repeat(MAX_RANK_LENGTH)}`;
		await sql`UPDATE issue SET rank = ${tooLong} WHERE id = ${c}`;
		const returned = await sql.begin("IMMEDIATE", (tx) =>
			moveRank(tx, { id: d, projectId: REB_PROJECT }, { before: c }),
		);
		const stored = (
			(await sql`SELECT rank FROM issue WHERE id = ${d}`) as { rank: string }[]
		)[0]?.rank;
		expect(returned).toBe(stored ?? "");
		expect(returned.length).toBeLessThanOrEqual(4);
		expect(head).not.toBe(tail);
	});
});

describe("issue_rank migration", () => {
	const migration = readdirSync("migrations").find((name) =>
		name.endsWith("_issue_rank.sql"),
	);

	test("ranks existing items in the order the board showed them", () => {
		const db = new Database(":memory:");
		db.run(
			"CREATE TABLE issue (id TEXT PRIMARY KEY, projectId TEXT NOT NULL, updatedAt INTEGER NOT NULL)",
		);
		const insert = db.prepare("INSERT INTO issue VALUES (?, ?, ?)");
		for (let n = 0; n < 70; n++) insert.run(`P-${n}`, "P", n);
		insert.run("Q-1", "Q", 5);
		db.run(readFileSync(`migrations/${migration}`, "utf8"));

		const ranked = db
			.query("SELECT id, projectId, rank FROM issue ORDER BY projectId, rank")
			.all() as { id: string; projectId: string; rank: string }[];
		const project = ranked.filter((row) => row.projectId === "P");
		expect(project.map((row) => row.id)).toEqual(
			Array.from({ length: 70 }, (_, n) => `P-${69 - n}`),
		);
		expect(new Set(project.map((row) => row.rank)).size).toBe(70);
		// Each one is a key the library builds on.
		for (const row of ranked) {
			expect(generateKeyBetween(row.rank, null) > row.rank).toBe(true);
		}
	});
});
