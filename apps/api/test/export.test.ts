import { beforeAll, describe, expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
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

// Reads a zip's central directory and inflates every file, by name.
function unzip(bytes: Uint8Array) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const end = bytes.byteLength - 22;
	expect(view.getUint32(end, true)).toBe(0x06054b50);
	const count = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	const files = new Map<string, string>();
	const decoder = new TextDecoder();
	for (let index = 0; index < count; index += 1) {
		expect(view.getUint32(at, true)).toBe(0x02014b50);
		const size = view.getUint32(at + 20, true);
		const nameLength = view.getUint16(at + 28, true);
		const extra = view.getUint16(at + 30, true);
		const local = view.getUint32(at + 42, true);
		const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
		const start =
			local +
			30 +
			view.getUint16(local + 26, true) +
			view.getUint16(local + 28, true);
		files.set(
			name,
			decoder.decode(inflateRawSync(bytes.subarray(start, start + size))),
		);
		at += 46 + nameLength + extra;
	}
	return files;
}

const unzipResponse = async (response: Response) =>
	unzip(new Uint8Array(await response.arrayBuffer()));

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
	const comment = await admin.client.comments.create({
		issueId: keys[0] as string,
		body: `Looks good, @[Someone else](user:${guest.id}). ![shot](/api/attachments/att-1)`,
	});
	await guest.client.comments.create({
		issueId: keys[0] as string,
		body: "Thanks.",
		replyToId: comment.id,
	});
	await sql`INSERT INTO attachment ${sql({
		id: "att-1",
		issueId: keys[0],
		commentId: null,
		uploaderId: admin.id,
		name: "screen [1].png",
		size: 2048,
		contentType: "image/png",
		storageKey: "att-1",
		createdAt: Date.now(),
	})}`;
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

	test("Markdown downloads a zip with a file per item and an index", async () => {
		const response = await exportAs(guest, "md");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("application/zip");
		expect(response.headers.get("content-disposition")).toBe(
			'attachment; filename="EXP-work-items-markdown.zip"',
		);
		const files = await unzipResponse(response);
		expect([...files.keys()]).toEqual([
			...keys.map((key) => `${key}.md`),
			"index.md",
		]);
		const first = files.get(`${keys[0]}.md`) ?? "";
		expect(first).toStartWith(
			`---\nkey: "${keys[0]}"\ntitle: "Plain title"\ntype: "task"\n`,
		);
		expect(first).toContain('labels: ["backend"]\n');
		expect(first).toContain(
			`url: "http://localhost/${WORKSPACE}/browse/${keys[0]}"\n---\n\n# Plain title\n\nAbout Plain title\n`,
		);
		expect(first).toContain(
			"## Attachments\n\n- [screen \\[1\\].png](http://localhost/api/attachments/att-1) (2.0 KB)\n",
		);
		expect(first).toMatch(
			/## Comments\n\n### ex-admin-\d+, \d{4}-\d\d-\d\d \d\d:\d\d UTC\n\nLooks good, @ex-guest-\d+\. !\[shot\]\(http:\/\/localhost\/api\/attachments\/att-1\)\n\n### ex-guest-\d+, [^\n]+\n\nIn reply to ex-admin-\d+, \d{4}-\d\d-\d\d \d\d:\d\d UTC\n\nThanks\.\n$/,
		);
		// A title's quotes and line break stay inside the front matter's string.
		expect(files.get(`${keys[1]}.md`)).toContain(
			'title: "Has \\"quotes\\", commas\\nand a line break"\n',
		);
		expect(files.get("index.md")).toBe(
			[
				"# Export",
				"",
				`- [${keys[0]}](${keys[0]}.md) Plain title (Backlog)`,
				`- [${keys[1]}](${keys[1]}.md) Has "quotes", commas and a line break (Backlog)`,
				`- [${keys[2]}](${keys[2]}.md) =HYPERLINK(1) (Backlog)`,
				"",
			].join("\n"),
		);
	});

	test("Markdown of the shown items and of a big project", async () => {
		const shown = await unzipResponse(
			await exportKeys(guest, "md", [keys[2] as string, "OTHER-1"]),
		);
		expect([...shown.keys()]).toEqual([`${keys[2]}.md`, "index.md"]);
		const big = await unzipResponse(await exportAs(admin, "md", {}, "EXPB"));
		expect(big.size).toBe(1204);
		expect(big.get("EXPB-1203.md")).toContain("# Item 1203");
		const empty = await unzipResponse(await exportAs(admin, "md", {}, "EXPE"));
		expect([...empty.keys()]).toEqual(["index.md"]);
	});

	test("an outsider can't export Markdown", async () => {
		expect((await exportAs(outsider, "md")).status).toBe(404);
		expect((await exportAs(null, "md")).status).toBe(401);
	});

	test("fix and affected releases come out by name in every format", async () => {
		const [r24, r25] = [
			await admin.client.releases.create({ projectId: PROJECT, name: "2.4" }),
			await admin.client.releases.create({
				projectId: PROJECT,
				name: "2.5; beta",
			}),
		];
		const key = keys[1] as string;
		await admin.client.issue.update({
			id: key,
			fixReleaseIds: [r25.id, r24.id],
			affectsReleaseIds: [r24.id],
		});

		const items = (await (await exportAs(guest, "json")).json()) as {
			key: string;
			fixReleases: string[];
			affectsReleases: string[];
		}[];
		expect(
			items.map(({ key, fixReleases, affectsReleases }) => ({
				key,
				fixReleases,
				affectsReleases,
			})),
		).toEqual([
			{ key: keys[0] as string, fixReleases: [], affectsReleases: [] },
			{ key, fixReleases: ["2.4", "2.5; beta"], affectsReleases: ["2.4"] },
			{ key: keys[2] as string, fixReleases: [], affectsReleases: [] },
		]);

		const [header, ...body] = parseCsv(
			await (await exportAs(admin, "csv")).text(),
		);
		const column = (name: string) => header?.indexOf(name) ?? -1;
		expect(header?.slice(column("Module"), column("Estimate") + 1)).toEqual([
			"Module",
			"Fix release",
			"Affects release",
			"Estimate",
		]);
		expect(body[1]?.[column("Fix release")]).toBe("2.4; 2.5; beta");
		expect(body[1]?.[column("Affects release")]).toBe("2.4");
		expect(body[0]?.[column("Fix release")]).toBe("");

		const files = await unzipResponse(await exportAs(guest, "md"));
		expect(files.get(`${key}.md`)).toContain(
			'fix_releases: ["2.4","2.5; beta"]\naffects_releases: ["2.4"]\n',
		);
		expect(files.get(`${keys[0]}.md`)).toContain(
			"fix_releases: []\naffects_releases: []\n",
		);
	});

	test("an unknown format or method is refused", async () => {
		expect((await exportAs(admin, "xml")).status).toBe(404);
		expect((await exportAs(admin, "csv", { method: "DELETE" })).status).toBe(
			405,
		);
	});
});
