import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { eventBus } = await import("@smelp/events");
const { router } = await import("../src/router");
const { liveEventOf, liveResponse, openLiveStreamCount } = await import(
	"../src/lib/live"
);

const sql = new DB().sqlite;
const auth = new Auth();

const OPEN = "LVO";
const SECRET = "LVS";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`lv-${name}-${userCount}@example.test`,
		name,
		`lv-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		headers,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.41" },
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

function first<T>(items: T[]): T {
	const [item] = items;
	if (item === undefined) throw new Error("Expected at least one item");
	return item;
}

// Reads a stream's events as they arrive, skipping comments like heartbeats.
async function openStream(headers: Headers, query = "") {
	const response = await liveResponse(
		new Request(`http://localhost/api/live${query}`, { headers }),
	);
	expect(response.status).toBe(200);
	const reader = (response.body as ReadableStream<Uint8Array>).getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	return {
		response,
		async next() {
			while (true) {
				const end = buffer.indexOf("\n\n");
				if (end >= 0) {
					const block = buffer.slice(0, end);
					buffer = buffer.slice(end + 2);
					const data = block
						.split("\n")
						.find((line) => line.startsWith("data: "));
					if (data) return JSON.parse(data.slice("data: ".length));
					continue;
				}
				const { value, done } = await reader.read();
				if (done) return null;
				buffer += decoder.decode(value, { stream: true });
			}
		},
		close: () => reader.cancel(),
	};
}

let workspaceId: string;
let owner: User;
let member: User;
const states = new Map<string, string>();
const firstStates = new Map<string, string>();
const items = new Map<string, string>();

beforeAll(async () => {
	owner = await createUser("owner");
	member = await createUser("member");
	workspaceId = (await owner.client.workspace.create({ name: "Live tests" }))
		.id;
	await addMember(workspaceId, member.id, "member");
	for (const id of [OPEN, SECRET]) {
		await owner.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId,
		});
		const stateIds = (await owner.client.states.find({ projectId: id })).map(
			(state) => state.id,
		);
		states.set(id, stateIds.at(-1) as string);
		firstStates.set(id, first(stateIds));
		const item = await owner.client.issue.create({
			title: `In ${id}`,
			description: "",
			state: first(stateIds),
			workspaceId,
			projectId: id,
		});
		items.set(id, item.id);
	}
	await addMember(OPEN, member.id, "member");
});

describe("the live stream", () => {
	test("is only for someone signed in", async () => {
		const anonymous = await liveResponse(
			new Request("http://localhost/api/live"),
		);
		expect(anonymous.status).toBe(401);
		const badToken = await liveResponse(
			new Request("http://localhost/api/live", {
				headers: { authorization: "Bearer smelp_nope" },
			}),
		);
		expect(badToken.status).toBe(401);
	});

	test("isn't buffered or cached on the way", async () => {
		const stream = await openStream(member.headers);
		expect(stream.response.headers.get("content-type")).toStartWith(
			"text/event-stream",
		);
		expect(stream.response.headers.get("x-accel-buffering")).toBe("no");
		expect(stream.response.headers.get("cache-control")).toContain("no-store");
		await stream.close();
	});

	test("tells a reader of the project what changed, and nobody else", async () => {
		const stream = await openStream(member.headers);
		// The member can't read SECRET, so the first event they get is OPEN's.
		await owner.client.issue.update({
			id: items.get(SECRET) as string,
			state: states.get(SECRET),
		});
		await owner.client.issue.update({
			id: items.get(OPEN) as string,
			state: states.get(OPEN),
		});
		await eventBus.drain();
		expect(await stream.next()).toEqual({
			kind: "issue.status_changed",
			workspaceId,
			projectId: OPEN,
			itemIds: [items.get(OPEN)],
		});
		await stream.close();
	});

	test("stops telling someone removed from the project", async () => {
		const stream = await openStream(member.headers);
		await sql`
			DELETE FROM auth_space_member
			WHERE spaceId = ${OPEN} AND userId = ${member.id}
		`;
		await owner.client.issue.update({
			id: items.get(OPEN) as string,
			state: firstStates.get(OPEN),
		});
		await eventBus.drain();
		await addMember(OPEN, member.id, "member");
		await owner.client.issue.update({
			id: items.get(OPEN) as string,
			title: "Back in view",
		});
		await eventBus.drain();
		expect(await stream.next()).toMatchObject({
			kind: "issue.updated",
			projectId: OPEN,
		});
		await stream.close();
	});

	test("can be narrowed to one workspace", async () => {
		const stream = await openStream(owner.headers, "?workspace=elsewhere");
		await owner.client.issue.update({
			id: items.get(OPEN) as string,
			title: "Unheard",
		});
		await eventBus.drain();
		const narrowed = await openStream(
			owner.headers,
			`?workspace=${workspaceId}`,
		);
		await owner.client.issue.update({
			id: items.get(OPEN) as string,
			title: "Heard",
		});
		await eventBus.drain();
		expect(await narrowed.next()).toMatchObject({ projectId: OPEN });
		// Delivery is done once the bus drains, so anything sent is already queued.
		const unheard = await Promise.race([stream.next(), Bun.sleep(50)]);
		expect(unheard).toBeUndefined();
		await stream.close();
		await narrowed.close();
	});

	test("tells the workspace's members, and the removed one, of a removal", async () => {
		const outsider = await createUser("outsider");
		const leaving = await createUser("leaving");
		await addMember(workspaceId, leaving.id, "member");
		const memberStream = await openStream(member.headers);
		const leavingStream = await openStream(leaving.headers);
		const outsiderStream = await openStream(outsider.headers);
		const memberId = (
			(await sql`
				SELECT id FROM auth_space_member
				WHERE spaceId = ${workspaceId} AND userId = ${leaving.id}
			`) as { id: string }[]
		)[0]?.id as string;
		await owner.client.workspaceMembers.remove({ workspaceId, memberId });
		await eventBus.drain();
		const removed = {
			kind: "workspace.member_removed",
			workspaceId,
			projectId: null,
			itemIds: [],
		};
		expect(await memberStream.next()).toEqual(removed);
		expect(await leavingStream.next()).toEqual(removed);
		const unheard = await Promise.race([outsiderStream.next(), Bun.sleep(50)]);
		expect(unheard).toBeUndefined();
		await memberStream.close();
		await leavingStream.close();
		await outsiderStream.close();
	});

	test("tells those who could see a deleted project, and nobody else", async () => {
		const id = "LVD";
		await owner.client.project.create({
			id,
			name: "Doomed",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId,
		});
		const memberStream = await openStream(member.headers);
		const ownerStream = await openStream(owner.headers);
		await owner.client.project.delete({ projectId: id });
		await eventBus.drain();
		// The member, not in the project, hears only the next change in one they are in.
		await owner.client.issue.update({
			id: items.get(OPEN) as string,
			title: "After the delete",
		});
		await eventBus.drain();
		expect(await ownerStream.next()).toEqual({
			kind: "project.deleted",
			workspaceId,
			projectId: id,
			itemIds: [],
		});
		expect(await memberStream.next()).toMatchObject({
			kind: "issue.updated",
			projectId: OPEN,
		});
		await memberStream.close();
		await ownerStream.close();
	});

	test("tells a deleted workspace's members", async () => {
		const doomed = (await owner.client.workspace.create({ name: "Doomed" })).id;
		await addMember(doomed, member.id, "member");
		const stream = await openStream(member.headers);
		await owner.client.workspace.delete({ workspaceId: doomed });
		await eventBus.drain();
		expect(await stream.next()).toEqual({
			kind: "workspace.deleted",
			workspaceId: doomed,
			projectId: null,
			itemIds: [],
		});
		await stream.close();
	});

	test("lets go of a stream when the tab closes", async () => {
		const before = openLiveStreamCount();
		const stream = await openStream(member.headers);
		expect(openLiveStreamCount()).toBe(before + 1);
		await stream.close();
		expect(openLiveStreamCount()).toBe(before);
	});
});

describe("liveEventOf", () => {
	test("names the item a comment is on", () => {
		expect(
			liveEventOf({
				type: "comment.created",
				workspaceId: "w",
				actorId: "u",
				entityId: "comment-id",
				payload: { projectId: "P", title: "T", issueId: "P-1" },
			}),
		).toEqual({
			kind: "comment.created",
			workspaceId: "w",
			projectId: "P",
			itemIds: ["P-1"],
		});
	});

	test("names no project for a change to the workspace's members", () => {
		expect(
			liveEventOf({
				type: "workspace.member_joined",
				workspaceId: "w",
				actorId: "u",
				entityId: "m",
				payload: { userId: "u", userName: null, role: "member" },
			}),
		).toEqual({
			kind: "workspace.member_joined",
			workspaceId: "w",
			projectId: null,
			itemIds: [],
		});
	});

	test("skips what is neither inside a project nor about a workspace's members", () => {
		expect(
			liveEventOf({
				type: "workspace.created",
				workspaceId: "w",
				actorId: "u",
				entityId: "w",
				payload: { name: "W" },
			}),
		).toBeNull();
	});
});
