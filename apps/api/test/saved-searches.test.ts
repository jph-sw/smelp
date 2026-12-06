import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "saved_search_tests";
const PROJECT = "SSRA";
const PRIVATE_PROJECT = "SSRP";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`ssr-${name}-${userCount}@example.test`,
		name,
		`ssr-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.34" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
let teammate: User;
let guest: User;
let outsider: User;
const anonymous = createRouterClient(router, {
	context: { headers: new Headers(), ip: "198.51.100.35" },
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

const searchNames = async (client: User["client"]) =>
	(await client.savedSearches.find({ workspaceId: WORKSPACE })).map(
		(search) => search.name,
	);

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	teammate = await createUser("teammate");
	guest = await createUser("guest");
	outsider = await createUser("outsider");

	await admin.client.workspace.create({ name: "Saved search tests" });
	for (const [id, access] of [
		[PROJECT, "public"],
		[PRIVATE_PROJECT, "private"],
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
	await addMember(WORKSPACE, member.id, "member");
	await addMember(WORKSPACE, teammate.id, "member");
	await addMember(WORKSPACE, guest.id, "guest");
	for (const user of [member, teammate, guest]) {
		await addMember(PROJECT, user.id, "member");
	}
	await addMember(PRIVATE_PROJECT, member.id, "member");
});

describe("saved searches", () => {
	test("a personal search keeps its query and shows only for its creator", async () => {
		const saved = await member.client.savedSearches.create({
			workspaceId: WORKSPACE,
			name: "  My open bugs  ",
			query: " type:bug is:open ",
			shared: false,
		});
		expect(saved).toMatchObject({
			name: "My open bugs",
			query: "type:bug is:open",
			shared: 0,
			workspaceId: WORKSPACE,
			userId: member.id,
			canEdit: true,
		});
		expect(await searchNames(member.client)).toContain("My open bugs");
		expect(await searchNames(teammate.client)).not.toContain("My open bugs");
		expect(await searchNames(admin.client)).not.toContain("My open bugs");
		await expectCode(
			teammate.client.savedSearches.update({ id: saved.id, name: "Mine" }),
			"NOT_FOUND",
		);
		await expectCode(
			admin.client.savedSearches.delete({ id: saved.id }),
			"NOT_FOUND",
		);
		await member.client.savedSearches.delete({ id: saved.id });
		expect(await searchNames(member.client)).not.toContain("My open bugs");
	});

	test("a shared search shows for every member, and only its owner and admins change it", async () => {
		const saved = await member.client.savedSearches.create({
			workspaceId: WORKSPACE,
			name: "Team crashes",
			query: "crash",
			shared: true,
		});
		for (const user of [teammate, guest, admin]) {
			expect(await searchNames(user.client)).toContain("Team crashes");
		}
		const seen = (
			await teammate.client.savedSearches.find({ workspaceId: WORKSPACE })
		).find((search) => search.id === saved.id);
		expect(seen?.canEdit).toBe(false);
		const asAdmin = (
			await admin.client.savedSearches.find({ workspaceId: WORKSPACE })
		).find((search) => search.id === saved.id);
		expect(asAdmin?.canEdit).toBe(true);

		await expectCode(
			teammate.client.savedSearches.update({ id: saved.id, name: "Ours" }),
			"FORBIDDEN",
		);
		await expectCode(
			teammate.client.savedSearches.delete({ id: saved.id }),
			"FORBIDDEN",
		);
		const renamed = await admin.client.savedSearches.update({
			id: saved.id,
			name: "Crashes",
		});
		expect(renamed).toMatchObject({ name: "Crashes", query: "crash" });
		const unshared = await member.client.savedSearches.update({
			id: saved.id,
			shared: false,
		});
		expect(unshared.shared).toBe(0);
		expect(await searchNames(teammate.client)).not.toContain("Crashes");
		await member.client.savedSearches.delete({ id: saved.id });
	});

	test("a guest can save a search for themselves but not share one", async () => {
		await expectCode(
			guest.client.savedSearches.create({
				workspaceId: WORKSPACE,
				name: "Guest shared",
				query: "crash",
				shared: true,
			}),
			"FORBIDDEN",
		);
		const saved = await guest.client.savedSearches.create({
			workspaceId: WORKSPACE,
			name: "Guest own",
			query: "crash",
			shared: false,
		});
		await expectCode(
			guest.client.savedSearches.update({ id: saved.id, shared: true }),
			"FORBIDDEN",
		);
		await guest.client.savedSearches.delete({ id: saved.id });
	});

	test("people outside the workspace see no saved searches", async () => {
		await expectCode(
			outsider.client.savedSearches.find({ workspaceId: WORKSPACE }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.savedSearches.create({
				workspaceId: WORKSPACE,
				name: "Sneaky",
				query: "crash",
				shared: false,
			}),
			"NOT_FOUND",
		);
		await expectCode(
			anonymous.savedSearches.find({ workspaceId: WORKSPACE }),
			"UNAUTHORIZED",
		);
	});

	test("a shared search only ever finds what the viewer can read", async () => {
		const create = async (projectId: string, title: string) => {
			const [state] = await member.client.states.find({ projectId });
			if (!state) throw new Error(`${projectId} has no states`);
			return member.client.issue.create({
				title,
				description: "",
				state: state.id,
				workspaceId: WORKSPACE,
				projectId,
			});
		};
		const visible = await create(PROJECT, "Sharedsearch visible crash");
		const hidden = await create(PRIVATE_PROJECT, "Sharedsearch hidden crash");
		const saved = await member.client.savedSearches.create({
			workspaceId: WORKSPACE,
			name: "Sharedsearch crashes",
			query: "Sharedsearch",
			shared: true,
		});
		const [found] = (
			await teammate.client.savedSearches.find({ workspaceId: WORKSPACE })
		).filter((search) => search.id === saved.id);
		if (!found) throw new Error("The shared search should be listed");

		const run = async (user: User) =>
			(
				await user.client.issues.search({
					workspaceId: WORKSPACE,
					query: found.query,
				})
			)
				.map((issue) => issue.id)
				.sort();
		expect(await run(member)).toEqual([visible.id, hidden.id].sort());
		expect(await run(teammate)).toEqual([visible.id]);
		await member.client.savedSearches.delete({ id: saved.id });
	});
});
