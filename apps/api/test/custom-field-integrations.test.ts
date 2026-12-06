import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { eventBus } = await import("@smelp/events");
const { router } = await import("../src/router");
const { mcpResponse } = await import("../src/lib/mcp");
const { projectExportResponse } = await import("../src/lib/export");
const { projectFullExportResponse } = await import("../src/lib/project-export");
const { webhooksIdle } = await import("../src/lib/webhooks");
const { chatMessage } = await import("../src/lib/webhook-formats");

const sql = new DB().sqlite;
const auth = new Auth();

const ENDPOINT = "http://smelp.test/mcp";
const IP = "198.18.9.1";
const PROJECT = "CFI";

let userCount = 0;
async function createUser(displayName: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`cfi-${userCount}@example.test`,
		`${displayName} Person`,
		displayName,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	const client = createRouterClient(router, { context: { headers, ip: IP } });
	return { id: user.id, displayName, headers, client };
}
type User = Awaited<ReturnType<typeof createUser>>;

const clients: Client[] = [];
async function connect(user: User) {
	const { token } = await user.client.apiTokens.create({
		name: "Agent",
		expiresInDays: null,
	});
	const client = new Client({ name: "test-agent", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(ENDPOINT), {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
			fetch: (url, init) => mcpResponse(new Request(String(url), init), IP),
		}),
	);
	clients.push(client);
	return client;
}

type ToolResult = { isError?: boolean; content: { text: string }[] };
async function call(client: Client, name: string, args = {}) {
	const result = (await client.callTool({
		name,
		arguments: args,
	})) as ToolResult;
	return { isError: result.isError ?? false, text: result.content[0]?.text };
}
async function value(client: Client, name: string, args = {}) {
	const result = await call(client, name, args);
	if (result.isError) throw new Error(`${name} failed: ${result.text}`);
	return JSON.parse(result.text ?? "");
}

type Received = { body: string };
const received: Received[] = [];
const listener = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(request) {
		received.push({ body: await request.text() });
		return new Response("ok");
	},
});

let admin: User;
let grace: User;
let agent: Client;
let workspaceId: string;
let stateId: string;
type Field = Awaited<ReturnType<User["client"]["customFields"]["create"]>>;
let customer: Field;
let severity: Field;
let platforms: Field;
let reviewer: Field;
let score: Field;
let signedOff: Field;
let launch: Field;
let titleField: Field;

const optionId = (field: Field, name: string) =>
	field.options.find((option) => option.name === name)?.id ?? "";

async function newItem(title: string, customFields = {}) {
	return admin.client.issue.create({
		title,
		description: "",
		state: stateId,
		workspaceId,
		projectId: PROJECT,
		customFields,
	});
}

async function settle() {
	await eventBus.drain();
	await webhooksIdle();
}

beforeAll(async () => {
	process.env.WEBHOOK_ALLOW_PRIVATE_ADDRESSES = "true";
	admin = await createUser("Ada");
	grace = await createUser("Grace");
	const workspace = await admin.client.workspace.create({
		name: "Field integrations",
	});
	workspaceId = workspace.id;
	await admin.client.project.create({
		id: PROJECT,
		name: "Fields",
		description: "",
		access: "public",
		icon: "AppWindowIcon",
		workspaceId,
	});
	for (const spaceId of [workspaceId, PROJECT]) {
		await sql`INSERT INTO auth_space_member ${sql({
			id: crypto.randomUUID(),
			spaceId,
			userId: grace.id,
			role: "member",
			createdAt: Date.now(),
		})}`;
	}
	stateId = (await admin.client.states.find({ projectId: PROJECT }))[0]
		?.id as string;
	const make = (name: string, type: Field["type"], options: string[] = []) =>
		admin.client.customFields.create({
			projectId: PROJECT,
			name,
			type,
			options,
		});
	customer = await make("Customer", "text");
	severity = await make("Severity", "select", ["Low", "High"]);
	platforms = await make("Platforms", "multi_select", ["Web", "iOS"]);
	reviewer = await make("Reviewer", "person");
	score = await make("Score", "number");
	signedOff = await make("Signed off", "checkbox");
	launch = await make("Launch", "date");
	// Named like a built-in export column.
	titleField = await make("Title", "text");
	agent = await connect(admin);
});

afterAll(async () => {
	await Promise.all(clients.map((client) => client.close()));
	listener.stop(true);
});

describe("MCP", () => {
	test("list_fields gives each field's type and option names", async () => {
		const fields = await value(agent, "list_fields", { project: PROJECT });
		expect(fields.slice(0, 3)).toEqual([
			{ name: "Customer", type: "text", options: [] },
			{ name: "Severity", type: "select", options: ["Low", "High"] },
			{ name: "Platforms", type: "multi_select", options: ["Web", "iOS"] },
		]);
	});

	test("update_work_item sets fields by name and get_work_item reads them back", async () => {
		const item = await newItem("Agent sets fields");
		const updated = await value(agent, "update_work_item", {
			key: item.id,
			fields: {
				customer: "Acme",
				Severity: "high",
				Platforms: ["Web", "iOS"],
				Reviewer: "grace",
				Score: 7,
				"Signed off": true,
				Launch: "2027-01-15",
			},
		});
		const expected = {
			Customer: "Acme",
			Severity: "High",
			Platforms: ["Web", "iOS"],
			Reviewer: "Grace",
			Score: 7,
			"Signed off": true,
			Launch: "2027-01-15",
			Title: null,
		};
		expect(updated.fields).toEqual(expected);
		expect(
			(await value(agent, "get_work_item", { key: item.id })).fields,
		).toEqual(expected);
		const stored = await admin.client.issue.find({ issueId: item.id });
		expect(stored.customFields[severity.id]).toBe(optionId(severity, "High"));
		expect(stored.customFields[reviewer.id]).toBe(grace.id);

		const cleared = await value(agent, "update_work_item", {
			key: item.id,
			fields: { Customer: null, Platforms: [] },
		});
		expect(cleared.fields.Customer).toBeNull();
		expect(cleared.fields.Platforms).toBeNull();
		expect(cleared.fields.Severity).toBe("High");
	});

	test("unknown fields, options and members fail with the valid names", async () => {
		const item = await newItem("Agent errs");
		const field = await call(agent, "update_work_item", {
			key: item.id,
			fields: { Colour: "red" },
		});
		expect(field.isError).toBe(true);
		expect(field.text).toContain('No field "Colour"');
		expect(field.text).toContain("Customer, Severity");
		const option = await call(agent, "update_work_item", {
			key: item.id,
			fields: { Severity: "Medium" },
		});
		expect(option.text).toContain('no option "Medium". Options: Low, High');
		const person = await call(agent, "update_work_item", {
			key: item.id,
			fields: { Reviewer: "Nobody" },
		});
		expect(person.text).toContain('No member "Nobody"');
		const number = await call(agent, "update_work_item", {
			key: item.id,
			fields: { Score: "lots" },
		});
		expect(number.text).toContain("Score: expected a number");
	});

	test("create_work_item takes fields, and a template's values fill the rest", async () => {
		await admin.client.issueTemplates.create({
			projectId: PROJECT,
			name: "Escalation",
			type: "bug",
			customFields: {
				[severity.id]: optionId(severity, "High"),
				[customer.id]: "Template customer",
			},
		});
		const created = await value(agent, "create_work_item", {
			project: PROJECT,
			title: "From a template",
			template: "Escalation",
			fields: { Customer: "Globex", "Signed off": false },
		});
		expect(created.fields).toMatchObject({
			Customer: "Globex",
			Severity: "High",
			"Signed off": false,
		});
	});
});

describe("templates", () => {
	test("preset values are checked, replaced on update and skipped once stale", async () => {
		const template = await admin.client.issueTemplates.create({
			projectId: PROJECT,
			name: "Review",
			type: "task",
			customFields: { [reviewer.id]: grace.id, [customer.id]: "  " },
		});
		expect(template.customFields).toEqual({ [reviewer.id]: grace.id });

		await expect(
			admin.client.issueTemplates.update({
				id: template.id,
				customFields: { [severity.id]: "not-an-option" },
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });

		const updated = await admin.client.issueTemplates.update({
			id: template.id,
			customFields: { [score.id]: 3 },
		});
		expect(updated.customFields).toEqual({ [score.id]: 3 });

		await admin.client.issueTemplates.update({
			id: template.id,
			customFields: { [reviewer.id]: grace.id },
		});
		await sql`DELETE FROM auth_space_member WHERE spaceId = ${PROJECT} AND userId = ${grace.id}`;
		try {
			const [stale] = (
				await admin.client.issueTemplates.find({ projectId: PROJECT })
			).filter((candidate) => candidate.id === template.id);
			expect(stale?.customFields).toEqual({});
		} finally {
			await sql`INSERT INTO auth_space_member ${sql({
				id: crypto.randomUUID(),
				spaceId: PROJECT,
				userId: grace.id,
				role: "member",
				createdAt: Date.now(),
			})}`;
		}
	});
});

describe("exports", () => {
	const exportAs = (format: string) =>
		projectExportResponse(
			new Request(`http://localhost/api/projects/${PROJECT}/export/${format}`, {
				headers: admin.headers,
			}),
			PROJECT,
			format,
		);

	let key: string;
	beforeAll(async () => {
		const item = await newItem("Exported", {
			[customer.id]: "=Acme",
			[platforms.id]: [optionId(platforms, "Web"), optionId(platforms, "iOS")],
			[reviewer.id]: grace.id,
			[score.id]: 4.5,
			[signedOff.id]: true,
			[titleField.id]: "Shadow",
		});
		key = item.id;
	});

	test("CSV has a column per field, with readable values", async () => {
		const text = await (await exportAs("csv")).text();
		const [header, ...rows] = text.replace(/^﻿/, "").split("\r\n");
		expect(
			header?.endsWith(
				"Description,Customer,Severity,Platforms,Reviewer,Score,Signed off,Launch,Field: Title",
			),
		).toBe(true);
		const row = rows.find((line) => line.startsWith(`${key},`));
		expect(row?.endsWith(",'=Acme,,Web; iOS,Grace,4.5,Yes,,Shadow")).toBe(true);
	});

	test("JSON and the Markdown bundle carry fields by name", async () => {
		const items = (await (await exportAs("json")).json()) as {
			key: string;
			fields: Record<string, unknown>;
		}[];
		expect(items.find((item) => item.key === key)?.fields).toEqual({
			Customer: "=Acme",
			Severity: null,
			Platforms: ["Web", "iOS"],
			Reviewer: "Grace",
			Score: 4.5,
			"Signed off": true,
			Launch: null,
			Title: "Shadow",
		});

		const zip = new Uint8Array(await (await exportAs("md")).arrayBuffer());
		const markdown = unzipFile(zip, `${key}.md`);
		expect(markdown).toContain(
			'fields:\n  "Customer": "=Acme"\n  "Severity": null\n  "Platforms": ["Web","iOS"]\n  "Reviewer": "Grace"\n  "Score": 4.5\n  "Signed off": true',
		);
	});

	test("the full project export lists the fields and each item's values", async () => {
		const response = await projectFullExportResponse(
			new Request(`http://localhost/api/projects/${PROJECT}/export/project`, {
				headers: admin.headers,
			}),
			PROJECT,
		);
		const body = (await response.json()) as {
			fields: { name: string; type: string; options: string[] }[];
			items: { key: string; fields: Record<string, unknown> }[];
		};
		expect(body.fields[1]).toEqual({
			name: "Severity",
			type: "select",
			options: ["Low", "High"],
		});
		expect(body.items.find((item) => item.key === key)?.fields.Reviewer).toBe(
			"Grace",
		);
	});
});

describe("webhooks and the feed", () => {
	test("a field change is sent with the item's current values, and chat reads it", async () => {
		const item = await newItem("Hooked");
		await admin.client.webhooks.create({
			workspaceId,
			projectId: PROJECT,
			url: `http://127.0.0.1:${listener.port}/hook`,
			events: ["issue.custom_field_changed", "issue.updated"],
		});
		await settle();
		received.length = 0;
		await admin.client.issue.update({
			id: item.id,
			customFields: {
				[customer.id]: "Acme",
				[signedOff.id]: true,
			},
		});
		await settle();
		const bodies = received.map(
			(delivery) => JSON.parse(delivery.body) as Record<string, unknown>,
		);
		const changes = bodies.filter(
			(body) => body.type === "issue.custom_field_changed",
		);
		expect(changes).toHaveLength(2);
		expect(changes[0]?.fields).toMatchObject({
			Customer: "Acme",
			"Signed off": true,
			Severity: null,
		});

		const appUrl = "https://smelp.example.test";
		const set = await chatMessage(
			changes.find(
				(body) =>
					(body.payload as { fieldName: string }).fieldName === "Customer",
			) as never,
			appUrl,
		);
		expect([set.actor, set.action, set.item?.key, set.detail]).toEqual([
			"Ada",
			'set "Customer" on',
			item.id,
			"to Acme",
		]);
		const checked = await chatMessage(
			changes.find(
				(body) =>
					(body.payload as { fieldName: string }).fieldName === "Signed off",
			) as never,
			appUrl,
		);
		expect(checked.action).toBe('checked "Signed off" on');
	});

	test("the workspace feed names the field and its new value", async () => {
		const item = await newItem("Fed");
		await admin.client.issue.update({
			id: item.id,
			customFields: { [launch.id]: "2027-03-01" },
		});
		await settle();
		const feed = await admin.client.activity.findWorkspace({ workspaceId });
		const entry = feed.events.find(
			(event) =>
				event.type === "issue.custom_field_changed" &&
				event.issue?.id === item.id,
		);
		expect(entry?.details).toEqual({
			name: "Launch",
			fieldType: "date",
			from: null,
			to: "2027-03-01",
			reason: null,
		});
	});
});

// Reads one file out of a zip by its central directory.
function unzipFile(bytes: Uint8Array, wanted: string) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const end = bytes.byteLength - 22;
	const count = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	const decoder = new TextDecoder();
	for (let index = 0; index < count; index += 1) {
		const size = view.getUint32(at + 20, true);
		const nameLength = view.getUint16(at + 28, true);
		const extra = view.getUint16(at + 30, true);
		const local = view.getUint32(at + 42, true);
		const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
		if (name === wanted) {
			const start =
				local +
				30 +
				view.getUint16(local + 26, true) +
				view.getUint16(local + 28, true);
			return decoder.decode(
				inflateRawSync(bytes.subarray(start, start + size)),
			);
		}
		at += 46 + nameLength + extra;
	}
	return null;
}
