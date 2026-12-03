import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB, queryCount } = await import("@smelp/db");
const { router } = await import("../src/router");
const { purgeTrash } = await import("../src/lib/trash");
const { eventBus } = await import("@smelp/events");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "relation_tests";
const OTHER_WORKSPACE = "relation_elsewhere";
const ALPHA = "RLA";
const BETA = "RLB";
const SECRET = "RLS";
const ELSEWHERE = "RLX";

function clientFor(token?: string) {
	const headers = new Headers(
		token ? { cookie: `auth_session=${token}` } : undefined,
	);
	return createRouterClient(router, {
		context: { headers, ip: "198.51.100.30" },
	});
}

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`relation-${name}-${userCount}@example.test`,
		name,
		`relation-${name}-${userCount}`,
		"correct-horse-battery",
	);
	return { id: user.id, client: clientFor(session.authSessionToken) };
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

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let owner: User;
let otherOwner: User;
let guest: User;
let betaOnly: User;

async function createProject(
	user: User,
	workspaceId: string,
	id: string,
	access: "public" | "private",
) {
	await user.client.project.create({
		id,
		name: `Project ${id}`,
		description: "",
		access,
		icon: "AppWindowIcon",
		workspaceId,
	});
}

async function createIssue(
	user: User,
	workspaceId: string,
	projectId: string,
	title: string,
) {
	const [state] = await user.client.states.find({ projectId });
	if (!state) throw new Error("Expected a state");
	const issue = await user.client.issue.create({
		title,
		description: "",
		state: state.id,
		workspaceId,
		projectId,
	});
	return issue.id;
}

const relationsOf = (user: User, issueId: string) =>
	user.client.issueRelations.find({ issueId });

beforeAll(async () => {
	owner = await createUser("owner");
	otherOwner = await createUser("other");
	guest = await createUser("guest");
	betaOnly = await createUser("betaonly");

	await owner.client.workspace.create({ name: "Relation tests" });
	await createProject(owner, WORKSPACE, ALPHA, "public");
	await createProject(owner, WORKSPACE, BETA, "public");
	await createProject(owner, WORKSPACE, SECRET, "private");
	await otherOwner.client.workspace.create({ name: "Relation elsewhere" });
	await createProject(otherOwner, OTHER_WORKSPACE, ELSEWHERE, "public");
	await addMember(OTHER_WORKSPACE, owner.id, "member");
	await addMember(ELSEWHERE, owner.id, "member");

	await addMember(WORKSPACE, guest.id, "guest");
	await addMember(ALPHA, guest.id, "guest");
	await addMember(WORKSPACE, betaOnly.id, "member");
	await addMember(BETA, betaOnly.id, "member");
});

describe("issue relations", () => {
	test("shows each relation from both sides with the inverse label", async () => {
		const a = await createIssue(owner, WORKSPACE, ALPHA, "Blocker");
		const b = await createIssue(owner, WORKSPACE, BETA, "Blocked");
		await owner.client.issueRelations.add({
			issueId: a,
			relatedId: b,
			kind: "blocks",
		});

		const fromA = await relationsOf(owner, a);
		expect(fromA).toHaveLength(1);
		expect(fromA[0]).toMatchObject({
			kind: "blocks",
			issue: { id: b, title: "Blocked", projectId: BETA },
		});
		const fromB = await relationsOf(owner, b);
		expect(fromB[0]).toMatchObject({ kind: "blocked_by", issue: { id: a } });
	});

	test("maps each kind to its inverse", async () => {
		const pairs = [
			["blocked_by", "blocks"],
			["relates", "relates"],
			["duplicates", "duplicated_by"],
			["duplicated_by", "duplicates"],
		] as const;
		for (const [kind, inverse] of pairs) {
			const a = await createIssue(owner, WORKSPACE, ALPHA, `A ${kind}`);
			const b = await createIssue(owner, WORKSPACE, ALPHA, `B ${kind}`);
			await owner.client.issueRelations.add({
				issueId: a,
				relatedId: b,
				kind,
			});
			expect((await relationsOf(owner, a))[0]?.kind).toBe(kind);
			expect((await relationsOf(owner, b))[0]?.kind).toBe(inverse);
		}
	});

	test("rejects a relation to itself", async () => {
		const a = await createIssue(owner, WORKSPACE, ALPHA, "Lonely");
		await expectCode(
			owner.client.issueRelations.add({
				issueId: a,
				relatedId: a,
				kind: "relates",
			}),
			"BAD_REQUEST",
		);
	});

	test("rejects a second relation between the same two items, either way round", async () => {
		const a = await createIssue(owner, WORKSPACE, ALPHA, "Dup one");
		const b = await createIssue(owner, WORKSPACE, ALPHA, "Dup two");
		await owner.client.issueRelations.add({
			issueId: a,
			relatedId: b,
			kind: "blocks",
		});
		await expectCode(
			owner.client.issueRelations.add({
				issueId: a,
				relatedId: b,
				kind: "blocks",
			}),
			"CONFLICT",
		);
		await expectCode(
			owner.client.issueRelations.add({
				issueId: b,
				relatedId: a,
				kind: "blocks",
			}),
			"CONFLICT",
		);
		await expectCode(
			owner.client.issueRelations.add({
				issueId: b,
				relatedId: a,
				kind: "relates",
			}),
			"CONFLICT",
		);
		expect(await relationsOf(owner, a)).toHaveLength(1);
	});

	test("rejects items from another workspace and unknown items", async () => {
		const a = await createIssue(owner, WORKSPACE, ALPHA, "Home");
		const x = await createIssue(owner, OTHER_WORKSPACE, ELSEWHERE, "Away");
		await expectCode(
			owner.client.issueRelations.add({
				issueId: a,
				relatedId: x,
				kind: "relates",
			}),
			"NOT_FOUND",
		);
		await expectCode(
			owner.client.issueRelations.add({
				issueId: a,
				relatedId: "NOPE-1",
				kind: "relates",
			}),
			"NOT_FOUND",
		);
	});

	test("can be removed from either side, and the other side loses it", async () => {
		const a = await createIssue(owner, WORKSPACE, ALPHA, "Remove one");
		const b = await createIssue(owner, WORKSPACE, ALPHA, "Remove two");
		await owner.client.issueRelations.add({
			issueId: a,
			relatedId: b,
			kind: "relates",
		});
		const [relation] = await relationsOf(owner, b);
		if (!relation) throw new Error("Expected a relation");
		await owner.client.issueRelations.remove({
			issueId: b,
			id: relation.id,
		});
		expect(await relationsOf(owner, a)).toEqual([]);
		expect(await relationsOf(owner, b)).toEqual([]);
		await expectCode(
			owner.client.issueRelations.remove({ issueId: b, id: relation.id }),
			"NOT_FOUND",
		);
	});

	test("deleting an item hides its relations, and emptying the trash removes them", async () => {
		const a = await createIssue(owner, WORKSPACE, ALPHA, "Keeper");
		const b = await createIssue(owner, WORKSPACE, ALPHA, "Goner");
		await owner.client.issueRelations.add({
			issueId: a,
			relatedId: b,
			kind: "blocks",
		});
		await owner.client.issue.delete({ id: b });
		expect(await relationsOf(owner, a)).toEqual([]);
		await owner.client.issue.restore({ id: b });
		expect(await relationsOf(owner, a)).toHaveLength(1);

		await owner.client.issue.delete({ id: b });
		await purgeTrash(Date.now() + 31 * 24 * 60 * 60 * 1000);
		const rows = await sql`
			SELECT id FROM issue_relation WHERE sourceId = ${b} OR targetId = ${b}
		`;
		expect(rows).toHaveLength(0);
	});

	test("guests can read relations but not change them", async () => {
		const a = await createIssue(owner, WORKSPACE, ALPHA, "Guest one");
		const b = await createIssue(owner, WORKSPACE, ALPHA, "Guest two");
		await expectCode(
			guest.client.issueRelations.add({
				issueId: a,
				relatedId: b,
				kind: "relates",
			}),
			"FORBIDDEN",
		);
		await owner.client.issueRelations.add({
			issueId: a,
			relatedId: b,
			kind: "relates",
		});
		const seen = await relationsOf(guest, a);
		expect(seen).toHaveLength(1);
		await expectCode(
			guest.client.issueRelations.remove({
				issueId: a,
				id: seen[0]?.id ?? "",
			}),
			"FORBIDDEN",
		);
	});

	test("hides items in projects the caller can't read", async () => {
		const a = await createIssue(owner, WORKSPACE, BETA, "Visible");
		const secret = await createIssue(owner, WORKSPACE, SECRET, "Hidden");
		await owner.client.issueRelations.add({
			issueId: a,
			relatedId: secret,
			kind: "relates",
		});
		expect(await relationsOf(owner, a)).toHaveLength(1);
		expect(await relationsOf(betaOnly, a)).toEqual([]);
		// Can't relate to what they can't read either.
		const b = await createIssue(owner, WORKSPACE, BETA, "Another visible");
		await expectCode(
			betaOnly.client.issueRelations.add({
				issueId: b,
				relatedId: secret,
				kind: "relates",
			}),
			"NOT_FOUND",
		);
	});

	test("archived projects are read-only on either side", async () => {
		const archived = await createIssue(owner, WORKSPACE, SECRET, "Frozen");
		const open = await createIssue(owner, WORKSPACE, ALPHA, "Open");
		const linked = await createIssue(owner, WORKSPACE, ALPHA, "Linked");
		await owner.client.issueRelations.add({
			issueId: open,
			relatedId: linked,
			kind: "relates",
		});
		await owner.client.issueRelations.add({
			issueId: archived,
			relatedId: open,
			kind: "blocks",
		});
		const [toArchived] = (await relationsOf(owner, open)).filter(
			(r) => r.issue.id === archived,
		);
		if (!toArchived) throw new Error("Expected a relation");

		await owner.client.project.archive({ projectId: SECRET });
		try {
			const other = await createIssue(owner, WORKSPACE, BETA, "Other");
			await expectCode(
				owner.client.issueRelations.add({
					issueId: archived,
					relatedId: other,
					kind: "relates",
				}),
				"FORBIDDEN",
			);
			await expectCode(
				owner.client.issueRelations.add({
					issueId: other,
					relatedId: archived,
					kind: "relates",
				}),
				"FORBIDDEN",
			);
			await expectCode(
				owner.client.issueRelations.remove({
					issueId: open,
					id: toArchived.id,
				}),
				"FORBIDDEN",
			);
			// Still listed.
			expect(await relationsOf(owner, archived)).toHaveLength(1);
		} finally {
			await owner.client.project.unarchive({ projectId: SECRET });
		}
	});

	test("logs adding and removing a relation", async () => {
		const a = await createIssue(owner, WORKSPACE, ALPHA, "Logged one");
		const b = await createIssue(owner, WORKSPACE, ALPHA, "Logged two");
		await owner.client.issueRelations.add({
			issueId: a,
			relatedId: b,
			kind: "blocked_by",
		});
		const [relation] = await relationsOf(owner, a);
		if (!relation) throw new Error("Expected a relation");
		await owner.client.issueRelations.remove({ issueId: a, id: relation.id });
		await eventBus.drain();

		const rows = (await sql`
			SELECT action, oldValue, newValue, metadata FROM activity_logs
			WHERE entityType = 'issue' AND entityId = ${a}
				AND action LIKE 'issue.relation_%'
			ORDER BY createdAt, rowid
		`) as {
			action: string;
			oldValue: string | null;
			newValue: string | null;
			metadata: string;
		}[];
		expect(rows.map((row) => row.action)).toEqual([
			"issue.relation_added",
			"issue.relation_removed",
		]);
		expect(rows[0]).toMatchObject({ oldValue: null, newValue: "blocked_by" });
		expect(rows[1]).toMatchObject({ oldValue: "blocked_by", newValue: null });
		expect(JSON.parse(rows[0]?.metadata ?? "{}")).toMatchObject({
			projectId: ALPHA,
			relatedId: b,
		});
		// The payload doesn't carry the other item's title.
		expect(JSON.parse(rows[0]?.metadata ?? "{}").relatedTitle).toBeUndefined();
	});

	test("a lost race on the unique index is a conflict naming the existing relation", async () => {
		const a = await createIssue(owner, WORKSPACE, ALPHA, "Race one");
		const b = await createIssue(owner, WORKSPACE, ALPHA, "Race two");
		const results = await Promise.allSettled([
			owner.client.issueRelations.add({
				issueId: a,
				relatedId: b,
				kind: "blocks",
			}),
			owner.client.issueRelations.add({
				issueId: b,
				relatedId: a,
				kind: "relates",
			}),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const failed = results.find((r) => r.status === "rejected");
		expect(failed).toMatchObject({ reason: { code: "CONFLICT" } });
		expect(await relationsOf(owner, a)).toHaveLength(1);

		// Sequentially too: the message says how they're already related.
		await expect(
			owner.client.issueRelations.add({
				issueId: b,
				relatedId: a,
				kind: "relates",
			}),
		).rejects.toMatchObject({
			code: "CONFLICT",
			message: expect.stringContaining(a),
		});
	});

	test("removing a relation to an item the caller can't read is not found", async () => {
		const visible = await createIssue(owner, WORKSPACE, BETA, "Rm visible");
		const secret = await createIssue(owner, WORKSPACE, SECRET, "Rm secret");
		await owner.client.issueRelations.add({
			issueId: visible,
			relatedId: secret,
			kind: "relates",
		});
		const [relation] = await relationsOf(owner, visible);
		if (!relation) throw new Error("Expected a relation");
		await expectCode(
			betaOnly.client.issueRelations.remove({
				issueId: visible,
				id: relation.id,
			}),
			"NOT_FOUND",
		);
		expect(await relationsOf(owner, visible)).toHaveLength(1);
	});

	test("the related item's id only shows in history to people who can read it", async () => {
		const visible = await createIssue(owner, WORKSPACE, BETA, "Hist visible");
		const secret = await createIssue(owner, WORKSPACE, SECRET, "Hist secret");
		await owner.client.issueRelations.add({
			issueId: visible,
			relatedId: secret,
			kind: "relates",
		});
		await eventBus.drain();

		const entry = (user: User) =>
			user.client.activity
				.findForIssue({ issueId: visible })
				.then((rows) =>
					rows.find((row) => row.action === "issue.relation_added"),
				);
		expect((await entry(owner))?.relatedId).toBe(secret);
		expect((await entry(betaOnly))?.relatedId).toBeNull();

		const feedEntry = async (user: User) => {
			const { events } = await user.client.activity.findWorkspace({
				workspaceId: WORKSPACE,
			});
			return events.find(
				(event) =>
					event.type === "issue.relation_added" && event.issue?.id === visible,
			);
		};
		expect((await feedEntry(owner))?.details.relatedId).toBe(secret);
		const hidden = await feedEntry(betaOnly);
		expect(hidden).toBeDefined();
		expect(hidden?.details.relatedId).toBeNull();
	});

	test("checks access for relations and history in the same number of queries for 1 related project as for 5", async () => {
		const one = await createIssue(owner, WORKSPACE, BETA, "One project");
		const five = await createIssue(owner, WORKSPACE, BETA, "Five projects");
		const relate = (issueId: string, relatedId: string) =>
			owner.client.issueRelations.add({ issueId, relatedId, kind: "relates" });
		await relate(one, await createIssue(owner, WORKSPACE, ALPHA, "Only"));

		// Readable and private projects mixed, so the batch must still tell them apart.
		const extra = ["RLP1", "RLP2"] as const;
		for (const id of extra)
			await createProject(owner, WORKSPACE, id, "private");
		const readable = await createIssue(owner, WORKSPACE, BETA, "Same project");
		const related = [
			readable,
			await createIssue(owner, WORKSPACE, ALPHA, "Other project"),
			await createIssue(owner, WORKSPACE, SECRET, "Secret"),
		];
		for (const id of extra) {
			related.push(await createIssue(owner, WORKSPACE, id, `Private ${id}`));
		}
		for (const id of related) await relate(five, id);
		await Bun.sleep(30);

		const queriesFor = async (user: User, issueId: string) => {
			const before = queryCount();
			await relationsOf(user, issueId);
			await user.client.activity.findForIssue({ issueId });
			return queryCount() - before;
		};
		for (const user of [owner, betaOnly]) {
			expect(await queriesFor(user, five)).toBe(await queriesFor(user, one));
		}

		// The owner sees all five; betaOnly is a member of BETA only.
		expect(await relationsOf(owner, five)).toHaveLength(5);
		const seen = await relationsOf(betaOnly, five);
		expect(seen.map((r) => r.issue.id)).toEqual([readable]);

		const history = await betaOnly.client.activity.findForIssue({
			issueId: five,
		});
		const shown = history
			.filter((row) => row.action === "issue.relation_added")
			.map((row) => row.relatedId);
		expect(shown).toHaveLength(5);
		expect(shown.filter((id) => id !== null)).toEqual([readable]);
		const ownerHistory = await owner.client.activity.findForIssue({
			issueId: five,
		});
		expect(
			ownerHistory
				.filter((row) => row.action === "issue.relation_added")
				.map((row) => row.relatedId),
		).toEqual(related);
	});
});

describe("blockers on the board", () => {
	const blockersOn = async (user: User, projectId: string, issueId: string) => {
		const { items } = await user.client.issues.find({ projectId });
		return items.find((item) => item.id === issueId)?.blockedBy;
	};
	const stateIn = async (projectId: string, group: string) => {
		const states = await owner.client.states.find({ projectId });
		const state = states.find((s) => s.group === group);
		if (!state) throw new Error(`Expected a ${group} state`);
		return state.id;
	};

	test("names each open blocker until it is done", async () => {
		const blocked = await createIssue(owner, WORKSPACE, ALPHA, "Waiting");
		const blocker = await createIssue(owner, WORKSPACE, ALPHA, "In the way");
		const other = await createIssue(owner, WORKSPACE, BETA, "Also in the way");
		expect(await blockersOn(owner, ALPHA, blocked)).toEqual([]);

		await owner.client.issueRelations.add({
			issueId: blocker,
			relatedId: blocked,
			kind: "blocks",
		});
		// Stored from the blocked side, as "blocked by".
		await owner.client.issueRelations.add({
			issueId: blocked,
			relatedId: other,
			kind: "blocked_by",
		});
		expect(await blockersOn(owner, ALPHA, blocked)).toEqual([
			{ id: blocker, title: "In the way" },
			{ id: other, title: "Also in the way" },
		]);
		// The blocker isn't blocked by what it blocks.
		expect(await blockersOn(owner, ALPHA, blocker)).toEqual([]);

		await owner.client.issue.update({
			id: blocker,
			state: await stateIn(ALPHA, "completed"),
		});
		await owner.client.issue.update({
			id: other,
			state: await stateIn(BETA, "completed"),
		});
		expect(await blockersOn(owner, ALPHA, blocked)).toEqual([]);
	});

	test("a done item isn't marked blocked", async () => {
		const done = await createIssue(owner, WORKSPACE, ALPHA, "Shipped anyway");
		const blocker = await createIssue(owner, WORKSPACE, ALPHA, "Still open");
		await owner.client.issueRelations.add({
			issueId: blocker,
			relatedId: done,
			kind: "blocks",
		});
		await owner.client.issue.update({
			id: done,
			state: await stateIn(ALPHA, "completed"),
		});
		expect(await blockersOn(owner, ALPHA, done)).toEqual([]);
	});

	test("leaves out blockers the reader can't see", async () => {
		const blocked = await createIssue(
			owner,
			WORKSPACE,
			BETA,
			"Waiting on secret",
		);
		const secret = await createIssue(
			owner,
			WORKSPACE,
			SECRET,
			"Secret blocker",
		);
		await owner.client.issueRelations.add({
			issueId: secret,
			relatedId: blocked,
			kind: "blocks",
		});
		expect(await blockersOn(owner, BETA, blocked)).toEqual([
			{ id: secret, title: "Secret blocker" },
		]);
		expect(await blockersOn(betaOnly, BETA, blocked)).toEqual([]);
	});
});
