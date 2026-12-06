import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { projectFullExportResponse } = await import("../src/lib/project-export");
const { projectExportResponse } = await import("../src/lib/export");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "full_export_tests";
const PROJECT = "FEX";
const HIDDEN = "FEXH";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`fx-${name}-${userCount}@example.test`,
		name,
		`fx-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		headers,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.22" },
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

const fullExport = (
	user: User | null,
	projectId = PROJECT,
	init: RequestInit = {},
) =>
	projectFullExportResponse(
		new Request(`http://localhost/api/projects/${projectId}/full-export`, {
			...init,
			headers: Object.fromEntries(user?.headers ?? []),
		}),
		projectId,
	);

type FullExport = {
	format: string;
	version: number;
	project: Record<string, unknown>;
	states: { name: string }[];
	labels: { name: string; color: string }[];
	cycles: { name: string }[];
	modules: { name: string }[];
	releases: Record<string, unknown>[];
	items: {
		key: string;
		title: string;
		fixReleases: string[];
		affectsReleases: string[];
		comments: {
			id: string;
			author: string;
			body: string;
			replyTo: string | null;
		}[];
		relations: { kind: string; item: string }[];
		links: { url: string; title: string | null }[];
		watchers: string[];
		attachments: Record<string, unknown>[];
	}[];
};

let admin: User;
let guest: User;
let outsider: User;
const keys: string[] = [];
let hiddenKey = "";
let commentId = "";
let attachmentId = "";

beforeAll(async () => {
	admin = await createUser("admin");
	guest = await createUser("guest");
	outsider = await createUser("outsider");

	await admin.client.workspace.create({ name: "Full export tests" });
	for (const id of [PROJECT, HIDDEN]) {
		await admin.client.project.create({
			id,
			name: id === PROJECT ? "Full export" : "Hidden",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
	}
	await addMember(WORKSPACE, guest.id, "member");
	await addMember(WORKSPACE, outsider.id, "member");
	await addMember(PROJECT, guest.id, "guest");

	const [state] = await admin.client.states.find({ projectId: PROJECT });
	if (!state) throw new Error("The project has no states");
	await admin.client.labels.create({
		projectId: PROJECT,
		name: "backend",
		color: "#112233",
	});
	await admin.client.cycles.create({
		projectId: PROJECT,
		name: "Sprint 1",
		startDate: "2026-12-01",
		endDate: "2026-12-14",
	});
	await admin.client.modules.create({ projectId: PROJECT, name: "Billing" });
	const release = await admin.client.releases.create({
		projectId: PROJECT,
		name: "1.0",
		description: "First cut",
		releaseDate: "2026-12-20",
	});
	await admin.client.releases.markReleased({ id: release.id });
	await admin.client.releases.create({ projectId: PROJECT, name: "1.1" });

	for (const title of ["First", "Second"]) {
		const item = await admin.client.issue.create({
			title,
			description: "",
			state: state.id,
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		});
		keys.push(item.id);
	}
	const [hiddenState] = await admin.client.states.find({ projectId: HIDDEN });
	hiddenKey = (
		await admin.client.issue.create({
			title: "Secret",
			description: "",
			state: hiddenState?.id as string,
			workspaceId: WORKSPACE,
			projectId: HIDDEN,
		})
	).id;

	const [first, second] = keys as [string, string];
	await admin.client.issue.update({ id: first, fixReleaseIds: [release.id] });
	const comment = await admin.client.comments.create({
		issueId: first,
		body: "Looks good",
	});
	commentId = comment.id;
	await guest.client.comments.create({
		issueId: first,
		body: "Agreed",
		replyToId: comment.id,
	});
	await admin.client.issueRelations.add({
		issueId: first,
		relatedId: second,
		kind: "blocks",
	});
	await admin.client.issueRelations.add({
		issueId: first,
		relatedId: hiddenKey,
		kind: "relates",
	});
	await admin.client.links.create({
		issueId: first,
		url: "https://example.com/spec",
		title: "Spec",
	});
	await admin.client.issue.setWatching({ issueId: first, watching: true });
	attachmentId = crypto.randomUUID();
	await sql`INSERT INTO attachment ${sql({
		id: attachmentId,
		issueId: first,
		commentId,
		uploaderId: admin.id,
		name: "screenshot.png",
		size: 1234,
		contentType: "image/png",
		storageKey: attachmentId,
		createdAt: Date.now(),
	})}`;
});

describe("exporting a whole project", () => {
	test("one JSON file holds the setup and every item with what hangs off it", async () => {
		const response = await fullExport(guest);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-disposition")).toBe(
			'attachment; filename="FEX-project.json"',
		);
		const data = (await response.json()) as FullExport;
		expect(data).toMatchObject({
			format: "smelp-project-export",
			version: 1,
			project: {
				key: PROJECT,
				name: "Full export",
				workspace: WORKSPACE,
				url: `http://localhost/${WORKSPACE}/projects/${PROJECT}`,
			},
			labels: [{ name: "backend", color: "#112233" }],
			cycles: [{ name: "Sprint 1", startDate: "2026-12-01" }],
			modules: [{ name: "Billing" }],
		});
		expect(data.releases).toEqual([
			{
				name: "1.0",
				description: "First cut",
				status: "released",
				startDate: null,
				releaseDate: "2026-12-20",
			},
			{
				name: "1.1",
				description: "",
				status: "unreleased",
				startDate: null,
				releaseDate: null,
			},
		]);
		expect(data.states.length).toBeGreaterThan(0);
		expect(data.items.map((item) => item.key)).toEqual(keys);

		const [first, second] = data.items;
		expect([first?.fixReleases, second?.fixReleases]).toEqual([["1.0"], []]);
		expect(first?.affectsReleases).toEqual([]);
		expect(first?.comments.map((c) => [c.author, c.body, c.replyTo])).toEqual([
			["fx-admin-1", "Looks good", null],
			["fx-guest-2", "Agreed", commentId],
		]);
		expect(first?.links).toMatchObject([
			{ url: "https://example.com/spec", title: "Spec" },
		]);
		expect(first?.watchers).toContain("fx-admin-1");
		expect(first?.attachments).toEqual([
			expect.objectContaining({
				name: "screenshot.png",
				size: 1234,
				contentType: "image/png",
				comment: commentId,
				uploadedBy: "fx-admin-1",
				url: `http://localhost/api/attachments/${attachmentId}`,
			}),
		]);
		// The relation reads from each side, as on the item page.
		expect(second?.relations).toMatchObject([
			{ kind: "blocked_by", item: keys[0] },
		]);
		expect(first?.relations.map((r) => [r.kind, r.item])).toContainEqual([
			"blocks",
			keys[1] as string,
		]);
	});

	test("relations to items the reader can't see are left out", async () => {
		const asGuest = (await (await fullExport(guest)).json()) as FullExport;
		expect(JSON.stringify(asGuest)).not.toContain(hiddenKey);
		const asAdmin = (await (await fullExport(admin)).json()) as FullExport;
		expect(asAdmin.items[0]?.relations).toContainEqual(
			expect.objectContaining({ kind: "relates", item: hiddenKey }),
		);
	});

	test("an empty project exports valid JSON", async () => {
		await admin.client.project.create({
			id: "FEXE",
			name: "Empty",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const data = (await (await fullExport(admin, "FEXE")).json()) as FullExport;
		expect(data.items).toEqual([]);
		expect(data.project.key).toBe("FEXE");
	});

	test("a project bigger than a page streams every item once, with its details", async () => {
		await admin.client.project.create({
			id: "FEXB",
			name: "Big",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const [state] = await admin.client.states.find({ projectId: "FEXB" });
		const now = Date.now();
		const count = 1203;
		const rows = Array.from({ length: count }, (_, index) => ({
			id: `FEXB-${index + 1}`,
			state: state?.id,
			title: `Item ${index + 1}`,
			description: "",
			type: "task",
			priority: "none",
			rank: String(index).padStart(5, "0"),
			workspaceId: WORKSPACE,
			projectId: "FEXB",
			createdAt: now,
			updatedAt: now,
		}));
		for (let start = 0; start < count; start += 100) {
			await sql`INSERT INTO issue ${sql(rows.slice(start, start + 100))}`;
		}
		await sql`INSERT INTO comment ${sql({
			id: crypto.randomUUID(),
			issueId: "FEXB-1203",
			authorId: admin.id,
			body: "Last one",
			createdAt: now,
			editedAt: null,
		})}`;
		const data = (await (await fullExport(admin, "FEXB")).json()) as FullExport;
		expect(data.items.map((item) => item.key)).toEqual(
			rows.map((row) => row.id),
		);
		expect(data.items.at(-1)?.comments.map((c) => c.body)).toEqual([
			"Last one",
		]);
	});

	test("it is refused exactly as the item export is", async () => {
		const itemExport = (user: User | null) =>
			projectExportResponse(
				new Request(`http://localhost/api/projects/${PROJECT}/export/json`, {
					headers: Object.fromEntries(user?.headers ?? []),
				}),
				PROJECT,
				"json",
			);
		for (const user of [outsider, null]) {
			const full = await fullExport(user);
			const items = await itemExport(user);
			expect(full.status).toBe(items.status);
			expect(await full.text()).toBe(await items.text());
		}
		expect((await fullExport(outsider)).status).toBe(404);
		expect((await fullExport(null)).status).toBe(401);
		expect((await fullExport(admin, PROJECT, { method: "POST" })).status).toBe(
			405,
		);
	});
});
