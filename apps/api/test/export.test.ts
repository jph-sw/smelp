import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { parseCsv } = await import("../src/lib/csv");
const { projectExportResponse } = await import("../src/lib/export");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "export_tests";
const PROJECT = "EXP";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`ex-${name}-${userCount}@example.test`,
		name,
		`ex-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		headers,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.21" },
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

const exportAs = (
	user: User | null,
	format: string,
	init: RequestInit = {},
	projectId = PROJECT,
) =>
	projectExportResponse(
		new Request(`http://localhost/api/projects/${projectId}/export/${format}`, {
			...init,
			headers: { ...Object.fromEntries(user?.headers ?? []), ...init.headers },
		}),
		projectId,
		format,
	);

const exportKeys = (user: User, format: string, keys: string[]) =>
	exportAs(user, format, {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			"sec-fetch-site": "same-origin",
		},
		body: new URLSearchParams({ keys: keys.join(" ") }).toString(),
	});

let admin: User;
let guest: User;
let outsider: User;
const keys: string[] = [];

beforeAll(async () => {
	admin = await createUser("admin");
	guest = await createUser("guest");
	outsider = await createUser("outsider");

	await admin.client.workspace.create({ name: "Export tests" });
	await admin.client.project.create({
		id: PROJECT,
		name: "Export",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	await addMember(WORKSPACE, guest.id, "member");
	await addMember(WORKSPACE, outsider.id, "member");
	await addMember(PROJECT, guest.id, "guest");

	const [state] = await admin.client.states.find({ projectId: PROJECT });
	if (!state) throw new Error("The project has no states");
	const label = await admin.client.labels.create({
		projectId: PROJECT,
		name: "backend",
		color: "#112233",
	});
	const titles = [
		"Plain title",
		'Has "quotes", commas\nand a line break',
		"=HYPERLINK(1)",
	];
	for (const title of titles) {
		const item = await admin.client.issue.create({
			title,
			description: `About ${title}`,
			state: state.id,
			workspaceId: WORKSPACE,
			projectId: PROJECT,
		});
		keys.push(item.id);
	}
	await admin.client.issue.setLabels({
		id: keys[0] as string,
		labelIds: [label.id],
	});
});

describe("exporting a project's work items", () => {
	test("JSON holds every item with names resolved", async () => {
		const response = await exportAs(guest, "json");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-disposition")).toBe(
			'attachment; filename="EXP-work-items.json"',
		);
		const items = (await response.json()) as Record<string, unknown>[];
		expect(items.map((item) => item.key)).toEqual(keys);
		expect(items[0]).toMatchObject({
			title: "Plain title",
			description: "About Plain title",
			labels: ["backend"],
			createdBy: "ex-admin-1",
			type: "task",
			url: `http://localhost/${WORKSPACE}/browse/${keys[0]}`,
		});
	});

	test("CSV holds every item, quoted where needed and safe to open", async () => {
		const response = await exportAs(admin, "csv");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(
			"text/csv; charset=utf-8",
		);
		const rows = parseCsv(await response.text());
		const [header, ...body] = rows;
		expect(header?.slice(0, 3)).toEqual(["Key", "Title", "Type"]);
		expect(body.map((row) => row[0])).toEqual(keys);
		expect(body.map((row) => row[1])).toEqual([
			"Plain title",
			'Has "quotes", commas\nand a line break',
			"'=HYPERLINK(1)",
		]);
		expect(body[0]?.[header?.indexOf("Labels") ?? -1]).toBe("backend");
	});

	test("an empty project exports valid empty files", async () => {
		await admin.client.project.create({
			id: "EXPE",
			name: "Empty",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const json = await exportAs(admin, "json", {}, "EXPE");
		expect(await json.json()).toEqual([]);
		const csv = await exportAs(admin, "csv", {}, "EXPE");
		expect(parseCsv(await csv.text())).toHaveLength(1);
	});

	test("a project bigger than a page streams every item once", async () => {
		await admin.client.project.create({
			id: "EXPB",
			name: "Big",
			description: "",
			access: "private",
			icon: "AppWindowIcon",
			workspaceId: WORKSPACE,
		});
		const [state] = await admin.client.states.find({ projectId: "EXPB" });
		const now = Date.now();
		const count = 1203;
		const rows = Array.from({ length: count }, (_, index) => ({
			id: `EXPB-${index + 1}`,
			state: state?.id,
			title: `Item ${index + 1}`,
			description: "",
			type: "task",
			priority: "none",
			rank: String(index).padStart(5, "0"),
			workspaceId: WORKSPACE,
			projectId: "EXPB",
			createdAt: now,
			updatedAt: now,
		}));
		for (let start = 0; start < count; start += 100) {
			await sql`INSERT INTO issue ${sql(rows.slice(start, start + 100))}`;
		}
		const items = (await (
			await exportAs(admin, "json", {}, "EXPB")
		).json()) as {
			key: string;
		}[];
		expect(items.map((item) => item.key)).toEqual(rows.map((row) => row.id));
		const csv = parseCsv(
			await (await exportAs(admin, "csv", {}, "EXPB")).text(),
		);
		expect(csv).toHaveLength(count + 1);
	});

	test("a POST exports only the items it names, in backlog order", async () => {
		const response = await exportKeys(guest, "json", [
			keys[2] as string,
			keys[0] as string,
			"OTHER-1",
		]);
		expect(response.status).toBe(200);
		const items = (await response.json()) as { key: string }[];
		expect(items.map((item) => item.key)).toEqual([
			keys[0] as string,
			keys[2] as string,
		]);
	});

	test("a POST from another site is refused", async () => {
		const response = await exportAs(guest, "csv", {
			method: "POST",
			headers: { "sec-fetch-site": "cross-site" },
			body: "keys=x",
		});
		expect(response.status).toBe(403);
	});

	test("nobody outside the project can export it", async () => {
		// Someone signed in who can't read a private project hears it doesn't exist.
		expect((await exportAs(outsider, "json")).status).toBe(404);
		expect((await exportAs(outsider, "csv")).status).toBe(404);
		expect((await exportAs(null, "json")).status).toBe(401);
	});

	test("an unknown format or method is refused", async () => {
		expect((await exportAs(admin, "xml")).status).toBe(404);
		expect((await exportAs(admin, "csv", { method: "DELETE" })).status).toBe(
			405,
		);
	});
});
