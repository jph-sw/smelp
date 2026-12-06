import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "release_tests";
const PROJECT = "VRA";
const OTHER_PROJECT = "VRB";
const PRIVATE_PROJECT = "VRP";
const ARCHIVED_PROJECT = "VRX";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`rl-${name}-${userCount}@example.test`,
		name,
		`rl-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.15" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
let outsider: User;
const anonymous = createRouterClient(router, {
	context: { headers: new Headers(), ip: "198.51.100.16" },
});

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

async function clearReleases(projectId = PROJECT) {
	await sql`DELETE FROM release WHERE projectId = ${projectId}`;
}

const names = async (projectId = PROJECT) =>
	(await admin.client.releases.find({ projectId })).map(
		(release) => release.name,
	);

beforeAll(async () => {
	admin = await createUser("Marisol");
	member = await createUser("Tobiah");
	outsider = await createUser("Quillon");

	await admin.client.workspace.create({ name: "Release tests" });
	for (const [id, access] of [
		[PROJECT, "public"],
		[OTHER_PROJECT, "public"],
		[PRIVATE_PROJECT, "private"],
		[ARCHIVED_PROJECT, "public"],
	] as const) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access,
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	for (const user of [member, outsider]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(PROJECT, member.id, "member");
});

describe("creating releases", () => {
	test("an admin creates a release, which starts unreleased at the end of the list", async () => {
		await clearReleases();
		const first = await admin.client.releases.create({
			projectId: PROJECT,
			name: "  1.0  ",
			description: "The first one",
			startDate: "2026-11-01",
			releaseDate: "2026-12-01",
		});
		expect(first).toMatchObject({
			projectId: PROJECT,
			name: "1.0",
			description: "The first one",
			startDate: "2026-11-01",
			releaseDate: "2026-12-01",
			status: "unreleased",
			position: 0,
			createdBy: admin.id,
		});
		const second = await admin.client.releases.create({
			projectId: PROJECT,
			name: "1.1",
		});
		expect(second).toMatchObject({
			description: "",
			startDate: null,
			releaseDate: null,
			position: 1,
		});
		expect(await names()).toEqual(["1.0", "1.1"]);
	});

	test("a name is used once per project, whatever its case, but another project can reuse it", async () => {
		await clearReleases();
		await clearReleases(OTHER_PROJECT);
		await admin.client.releases.create({ projectId: PROJECT, name: "v2" });
		await expectCode(
			admin.client.releases.create({ projectId: PROJECT, name: "V2" }),
			"CONFLICT",
		);
		await admin.client.releases.create({
			projectId: OTHER_PROJECT,
			name: "v2",
		});
		const other = await admin.client.releases.create({
			projectId: PROJECT,
			name: "v3",
		});
		await expectCode(
			admin.client.releases.update({ id: other.id, name: "V2" }),
			"CONFLICT",
		);
	});

	test("dates must be real days, and the start can't be after the release", async () => {
		await clearReleases();
		for (const releaseDate of ["2026-02-30", "next week", "2026-1-5"]) {
			await expectCode(
				admin.client.releases.create({
					projectId: PROJECT,
					name: "Bad",
					releaseDate,
				}),
				"BAD_REQUEST",
			);
		}
		await expectCode(
			admin.client.releases.create({
				projectId: PROJECT,
				name: "Backwards",
				startDate: "2026-12-02",
				releaseDate: "2026-12-01",
			}),
			"BAD_REQUEST",
		);
		const same = await admin.client.releases.create({
			projectId: PROJECT,
			name: "Same day",
			startDate: "2026-12-01",
			releaseDate: "2026-12-01",
		});
		await expectCode(
			admin.client.releases.update({ id: same.id, startDate: "2026-12-05" }),
			"BAD_REQUEST",
		);
	});
});

describe("changing releases", () => {
	test("an update changes only the fields it sends", async () => {
		await clearReleases();
		const release = await admin.client.releases.create({
			projectId: PROJECT,
			name: "2.0",
			description: "Big one",
			releaseDate: "2027-01-15",
		});
		const renamed = await admin.client.releases.update({
			id: release.id,
			name: "2.0.0",
		});
		expect(renamed).toMatchObject({
			name: "2.0.0",
			description: "Big one",
			releaseDate: "2027-01-15",
			status: "unreleased",
		});
		const cleared = await admin.client.releases.update({
			id: release.id,
			releaseDate: null,
			status: "archived",
		});
		expect(cleared).toMatchObject({
			name: "2.0.0",
			releaseDate: null,
			status: "archived",
		});
	});

	test("marking released keeps a set date, takes a given one, or fills today", async () => {
		await clearReleases();
		const dated = await admin.client.releases.create({
			projectId: PROJECT,
			name: "Dated",
			releaseDate: "2026-10-10",
		});
		expect(
			await admin.client.releases.markReleased({ id: dated.id }),
		).toMatchObject({
			status: "released",
			releaseDate: "2026-10-10",
		});

		const given = await admin.client.releases.create({
			projectId: PROJECT,
			name: "Given",
			releaseDate: "2026-10-10",
		});
		expect(
			await admin.client.releases.markReleased({
				id: given.id,
				releaseDate: "2026-10-12",
			}),
		).toMatchObject({ status: "released", releaseDate: "2026-10-12" });

		const open = await admin.client.releases.create({
			projectId: PROJECT,
			name: "Open",
		});
		const today = new Date().toISOString().slice(0, 10);
		const released = await admin.client.releases.markReleased({ id: open.id });
		expect(released.status).toBe("released");
		// The day can turn between the two calls.
		expect((released.releaseDate ?? "") >= today).toBe(true);
	});

	test("marking released refuses a date before the start", async () => {
		await clearReleases();
		const release = await admin.client.releases.create({
			projectId: PROJECT,
			name: "Started",
			startDate: "2026-11-20",
		});
		await expectCode(
			admin.client.releases.markReleased({
				id: release.id,
				releaseDate: "2026-11-19",
			}),
			"BAD_REQUEST",
		);
		expect(
			(await admin.client.releases.find({ projectId: PROJECT }))[0]?.status,
		).toBe("unreleased");
	});

	test("reordering takes every release in the project once", async () => {
		await clearReleases();
		const [a, b, c] = [
			await admin.client.releases.create({ projectId: PROJECT, name: "A" }),
			await admin.client.releases.create({ projectId: PROJECT, name: "B" }),
			await admin.client.releases.create({ projectId: PROJECT, name: "C" }),
		];
		await admin.client.releases.reorder({
			projectId: PROJECT,
			releaseIds: [c.id, a.id, b.id],
		});
		expect(await names()).toEqual(["C", "A", "B"]);

		for (const releaseIds of [
			[c.id, a.id],
			[c.id, a.id, a.id],
			[c.id, a.id, b.id, "missing"],
		]) {
			await expectCode(
				admin.client.releases.reorder({ projectId: PROJECT, releaseIds }),
				"BAD_REQUEST",
			);
		}
		const other = await admin.client.releases.create({
			projectId: OTHER_PROJECT,
			name: "Elsewhere",
		});
		await expectCode(
			admin.client.releases.reorder({
				projectId: PROJECT,
				releaseIds: [c.id, a.id, other.id],
			}),
			"BAD_REQUEST",
		);
		expect(await names()).toEqual(["C", "A", "B"]);
	});

	test("deleting a release removes it", async () => {
		await clearReleases();
		const release = await admin.client.releases.create({
			projectId: PROJECT,
			name: "Doomed",
		});
		expect(await admin.client.releases.delete({ id: release.id })).toEqual({
			id: release.id,
		});
		expect(await names()).toEqual([]);
		await expectCode(
			admin.client.releases.delete({ id: release.id }),
			"NOT_FOUND",
		);
	});
});

describe("who can see and change releases", () => {
	test("project members read releases, but only admins write", async () => {
		await clearReleases();
		const release = await admin.client.releases.create({
			projectId: PROJECT,
			name: "Readable",
		});
		expect(
			(await member.client.releases.find({ projectId: PROJECT })).map(
				(r) => r.name,
			),
		).toEqual(["Readable"]);

		await expectCode(
			member.client.releases.create({ projectId: PROJECT, name: "Nope" }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.releases.update({ id: release.id, name: "Nope" }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.releases.markReleased({ id: release.id }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.releases.reorder({
				projectId: PROJECT,
				releaseIds: [release.id],
			}),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.releases.delete({ id: release.id }),
			"FORBIDDEN",
		);
		await expectCode(
			anonymous.releases.create({ projectId: PROJECT, name: "Nope" }),
			"UNAUTHORIZED",
		);
		expect(await names()).toEqual(["Readable"]);
	});

	test("a private project's releases look missing to someone outside it", async () => {
		await clearReleases(PRIVATE_PROJECT);
		const hidden = await admin.client.releases.create({
			projectId: PRIVATE_PROJECT,
			name: "Secret",
		});
		await expectCode(
			outsider.client.releases.find({ projectId: PRIVATE_PROJECT }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.releases.update({ id: hidden.id, name: "Peek" }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.releases.markReleased({ id: hidden.id }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.releases.delete({ id: hidden.id }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.releases.update({ id: "no-such-release", name: "x" }),
			"NOT_FOUND",
		);
	});

	test("an archived project's releases can be read but not changed", async () => {
		const release = await admin.client.releases.create({
			projectId: ARCHIVED_PROJECT,
			name: "Frozen",
		});
		await admin.client.project.archive({ projectId: ARCHIVED_PROJECT });
		expect(await names(ARCHIVED_PROJECT)).toEqual(["Frozen"]);
		await expectCode(
			admin.client.releases.create({
				projectId: ARCHIVED_PROJECT,
				name: "More",
			}),
			"FORBIDDEN",
		);
		await expectCode(
			admin.client.releases.markReleased({ id: release.id }),
			"FORBIDDEN",
		);
	});

	test("deleting the project deletes its releases", async () => {
		await clearReleases(OTHER_PROJECT);
		await admin.client.releases.create({
			projectId: OTHER_PROJECT,
			name: "Goes with it",
		});
		await sql`DELETE FROM project WHERE id = ${OTHER_PROJECT}`;
		const left = await sql`
			SELECT id FROM release WHERE projectId = ${OTHER_PROJECT}
		`;
		expect(left).toEqual([]);
	});
});
