import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB, DEFAULTS } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "custom_field_tests";
const PROJECT = "CFA";
const OTHER_PROJECT = "CFB";
const PRIVATE_PROJECT = "CFP";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`cf-${name}-${userCount}@example.test`,
		name,
		`cf-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.14" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let member: User;
let outsider: User;
const firstState: Record<string, string> = {};

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

async function newItem(title: string) {
	return member.client.issue.create({
		title,
		description: "",
		state: firstState[PROJECT] ?? "",
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});
}

// SMELP-316 adds the route that sets values. Until then the tests write them
// straight into the table.
async function setValue(fieldId: string, issueId: string, value: unknown) {
	await sql`INSERT INTO custom_field_value ${sql({
		fieldId,
		issueId,
		value: JSON.stringify(value),
		updatedAt: Date.now(),
	})}`;
}

const valuesOf = async (fieldId: string) =>
	(
		(await sql`
			SELECT issueId, value FROM custom_field_value WHERE fieldId = ${fieldId}
		`) as { issueId: string; value: string }[]
	).map((row) => ({ issueId: row.issueId, value: JSON.parse(row.value) }));

const names = async (projectId = PROJECT) =>
	(await admin.client.customFields.find({ projectId })).map(
		(field) => field.name,
	);

async function clearFields(projectId = PROJECT) {
	await sql`DELETE FROM custom_field WHERE projectId = ${projectId}`;
}

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	outsider = await createUser("outsider");

	await admin.client.workspace.create({ name: "Custom field tests" });
	for (const [id, access] of [
		[PROJECT, "public"],
		[OTHER_PROJECT, "public"],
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
		const [state] = await admin.client.states.find({ projectId: id });
		firstState[id] = state?.id ?? "";
	}
	for (const user of [member, outsider]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(PROJECT, member.id, "member");
});

describe("defining fields", () => {
	test("admins add a field of every type, listed in the order they were added", async () => {
		await clearFields();
		for (const type of DEFAULTS.CUSTOM_FIELD_TYPES) {
			const options =
				type === "select" || type === "multi_select" ? ["Low", "High"] : [];
			const field = await admin.client.customFields.create({
				projectId: PROJECT,
				name: `  Field ${type}  `,
				type,
				options,
			});
			expect(field).toMatchObject({
				projectId: PROJECT,
				name: `Field ${type}`,
				type,
				valueCount: 0,
			});
			expect(field.options.map((option) => option.name)).toEqual(options);
		}
		const fields = await member.client.customFields.find({
			projectId: PROJECT,
		});
		expect(fields.map((field) => field.type)).toEqual([
			...DEFAULTS.CUSTOM_FIELD_TYPES,
		]);
		expect(fields.map((field) => field.position)).toEqual([
			0, 1, 2, 3, 4, 5, 6, 7,
		]);
	});

	test("a name is used once per project, whatever its case, but another project can reuse it", async () => {
		await clearFields();
		await admin.client.customFields.create({
			projectId: PROJECT,
			name: "Customer",
			type: "text",
		});
		await expectCode(
			admin.client.customFields.create({
				projectId: PROJECT,
				name: "customer",
				type: "number",
			}),
			"CONFLICT",
		);
		await admin.client.customFields.create({
			projectId: OTHER_PROJECT,
			name: "Customer",
			type: "text",
		});
		const other = await admin.client.customFields.create({
			projectId: PROJECT,
			name: "Severity",
			type: "text",
		});
		await expectCode(
			admin.client.customFields.update({ id: other.id, name: "CUSTOMER" }),
			"CONFLICT",
		);
	});

	test("options belong to selects only, each with a different name", async () => {
		await clearFields();
		await expectCode(
			admin.client.customFields.create({
				projectId: PROJECT,
				name: "Notes",
				type: "text",
				options: ["a"],
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.customFields.create({
				projectId: PROJECT,
				name: "Env",
				type: "select",
				options: ["Prod", "prod"],
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.customFields.create({
				projectId: PROJECT,
				name: "Bad",
				// @ts-expect-error not a field type
				type: "formula",
			}),
			"BAD_REQUEST",
		);
	});

	test("renaming keeps the type, options and position", async () => {
		await clearFields();
		const field = await admin.client.customFields.create({
			projectId: PROJECT,
			name: "Env",
			type: "select",
			options: ["Prod"],
		});
		const renamed = await admin.client.customFields.update({
			id: field.id,
			name: "Environment",
		});
		expect(renamed).toMatchObject({
			id: field.id,
			name: "Environment",
			type: "select",
			position: field.position,
			options: field.options,
		});
		expect(await names()).toEqual(["Environment"]);
	});

	test("reordering takes every field of the project once", async () => {
		await clearFields();
		const ids: string[] = [];
		for (const name of ["A", "B", "C"]) {
			ids.push(
				(
					await admin.client.customFields.create({
						projectId: PROJECT,
						name,
						type: "text",
					})
				).id,
			);
		}
		const [a, b, c] = ids as [string, string, string];
		await admin.client.customFields.reorder({
			projectId: PROJECT,
			fieldIds: [c, a, b],
		});
		expect(await names()).toEqual(["C", "A", "B"]);

		await expectCode(
			admin.client.customFields.reorder({
				projectId: PROJECT,
				fieldIds: [c, a],
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.customFields.reorder({
				projectId: PROJECT,
				fieldIds: [c, a, a],
			}),
			"BAD_REQUEST",
		);
		const elsewhere = await admin.client.customFields.create({
			projectId: OTHER_PROJECT,
			name: "Elsewhere",
			type: "text",
		});
		await expectCode(
			admin.client.customFields.reorder({
				projectId: PROJECT,
				fieldIds: [c, a, elsewhere.id],
			}),
			"BAD_REQUEST",
		);
		expect(await names()).toEqual(["C", "A", "B"]);

		// A field added after a delete still goes to the end.
		await admin.client.customFields.delete({ id: a });
		await admin.client.customFields.create({
			projectId: PROJECT,
			name: "D",
			type: "text",
		});
		expect(await names()).toEqual(["C", "B", "D"]);
	});
});

describe("options and values", () => {
	test("editing options keeps the ids sent back and takes removed ones off values", async () => {
		await clearFields();
		const select = await admin.client.customFields.create({
			projectId: PROJECT,
			name: "Severity",
			type: "select",
			options: ["Low", "High", "Critical"],
		});
		const multi = await admin.client.customFields.create({
			projectId: PROJECT,
			name: "Platforms",
			type: "multi_select",
			options: ["Web", "iOS", "Android"],
		});
		const [low, high, critical] = select.options as [
			{ id: string; name: string },
			{ id: string; name: string },
			{ id: string; name: string },
		];
		const [web, ios, android] = multi.options.map((option) => option.id) as [
			string,
			string,
			string,
		];
		const one = await newItem("one");
		const two = await newItem("two");
		await setValue(select.id, one.id, high.id);
		await setValue(select.id, two.id, critical.id);
		await setValue(multi.id, one.id, [web, ios]);
		await setValue(multi.id, two.id, [ios]);

		const edited = await admin.client.customFields.update({
			id: select.id,
			options: [
				{ id: critical.id, name: "Blocker" },
				{ id: low.id, name: "Low" },
				{ name: "Medium" },
			],
		});
		expect(edited.options.map((option) => option.name)).toEqual([
			"Blocker",
			"Low",
			"Medium",
		]);
		expect(edited.options[0]?.id).toBe(critical.id);
		expect(edited.valueCount).toBe(1);
		expect(await valuesOf(select.id)).toEqual([
			{ issueId: two.id, value: critical.id },
		]);

		await admin.client.customFields.update({
			id: multi.id,
			options: [
				{ id: web, name: "Web" },
				{ id: android, name: "Android" },
			],
		});
		expect(await valuesOf(multi.id)).toEqual([
			{ issueId: one.id, value: [web] },
		]);

		await expectCode(
			admin.client.customFields.update({
				id: select.id,
				options: [{ id: "not-an-option", name: "Ghost" }],
			}),
			"BAD_REQUEST",
		);
		await expectCode(
			admin.client.customFields.update({
				id: select.id,
				options: [
					{ id: low.id, name: "Low" },
					{ id: low.id, name: "Lower" },
				],
			}),
			"BAD_REQUEST",
		);
	});

	test("the value count leaves out items in the trash, and deleting a field deletes its values", async () => {
		await clearFields();
		const field = await admin.client.customFields.create({
			projectId: PROJECT,
			name: "Customer",
			type: "text",
		});
		const kept = await newItem("kept");
		const trashed = await newItem("trashed");
		await setValue(field.id, kept.id, "Acme");
		await setValue(field.id, trashed.id, "Initech");
		await sql`UPDATE issue SET deletedAt = ${Date.now()} WHERE id = ${trashed.id}`;

		const [listed] = await admin.client.customFields.find({
			projectId: PROJECT,
		});
		expect(listed?.valueCount).toBe(1);

		await admin.client.customFields.delete({ id: field.id });
		expect(await names()).toEqual([]);
		expect(await valuesOf(field.id)).toEqual([]);
	});

	test("the database keeps one value per field and item, as valid JSON", async () => {
		await clearFields();
		const field = await admin.client.customFields.create({
			projectId: PROJECT,
			name: "Points",
			type: "number",
		});
		const item = await newItem("valued");
		await setValue(field.id, item.id, 3);
		await expect(setValue(field.id, item.id, 5)).rejects.toThrow();
		const other = await newItem("bad json");
		const badJson = async () => {
			await sql`INSERT INTO custom_field_value ${sql({
				fieldId: field.id,
				issueId: other.id,
				value: "{not json",
				updatedAt: Date.now(),
			})}`;
		};
		await expect(badJson()).rejects.toThrow();
	});
});

describe("who can manage fields", () => {
	test("a member who isn't an admin can read fields but not change them", async () => {
		await clearFields();
		const field = await admin.client.customFields.create({
			projectId: PROJECT,
			name: "Customer",
			type: "text",
		});
		expect(
			(await member.client.customFields.find({ projectId: PROJECT })).length,
		).toBe(1);
		await expectCode(
			member.client.customFields.create({
				projectId: PROJECT,
				name: "Mine",
				type: "text",
			}),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.customFields.update({ id: field.id, name: "Renamed" }),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.customFields.reorder({
				projectId: PROJECT,
				fieldIds: [field.id],
			}),
			"FORBIDDEN",
		);
		await expectCode(
			member.client.customFields.delete({ id: field.id }),
			"FORBIDDEN",
		);
		expect(await names()).toEqual(["Customer"]);
	});

	test("a private project's fields stay hidden from people outside it", async () => {
		const field = await admin.client.customFields.create({
			projectId: PRIVATE_PROJECT,
			name: "Secret",
			type: "text",
		});
		await expectCode(
			outsider.client.customFields.find({ projectId: PRIVATE_PROJECT }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.customFields.delete({ id: field.id }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.customFields.delete({ id: "no-such-field" }),
			"NOT_FOUND",
		);
	});
});
