import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { eventBus } = await import("@smelp/events");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "custom_value_tests";
const PROJECT = "CVA";
const TARGET = "CVB";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`cv-${name}-${userCount}@example.test`,
		name,
		`cv-${name}-${userCount}`,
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

type Field = Awaited<ReturnType<User["client"]["customFields"]["create"]>>;
let fields: Awaited<ReturnType<typeof defineFields>>;

async function defineFields(projectId: string) {
	const make = (name: string, type: Field["type"], options: string[] = []) =>
		admin.client.customFields.create({ projectId, name, type, options });
	return {
		text: await make("Customer", "text"),
		number: await make("Score", "number"),
		date: await make("Launch", "date"),
		select: await make("Severity", "select", ["Low", "High"]),
		multi: await make("Platforms", "multi_select", ["Web", "iOS", "Android"]),
		person: await make("Reviewer", "person"),
		url: await make("Spec", "url"),
		checkbox: await make("Signed off", "checkbox"),
	};
}

const optionId = (field: Field, name: string) =>
	field.options.find((option) => option.name === name)?.id ?? "";

async function newItem(title: string, customFields?: Record<string, unknown>) {
	return member.client.issue.create({
		title,
		description: "",
		state: firstState[PROJECT] ?? "",
		workspaceId: WORKSPACE,
		projectId: PROJECT,
		// biome-ignore lint/suspicious/noExplicitAny: the API checks the values
		customFields: customFields as any,
	});
}

// Events are saved a moment after the request returns.
async function fieldActivity(issueId: string) {
	await eventBus.drain();
	return (await member.client.activity.findForIssue({ issueId }))
		.filter((entry) => entry.action === "issue.custom_field_changed")
		.map(({ fieldName, fieldType, oldValue, newValue, reason }) => ({
			fieldName,
			fieldType,
			oldValue,
			newValue,
			reason,
		}));
}

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	outsider = await createUser("outsider");

	await admin.client.workspace.create({ name: "Custom value tests" });
	for (const id of [PROJECT, TARGET]) {
		await admin.client.project.create({
			id,
			name: `Project ${id}`,
			description: "",
			access: "public",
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
	await addMember(TARGET, member.id, "member");
});

beforeEach(async () => {
	await sql`DELETE FROM custom_field`;
	fields = await defineFields(PROJECT);
});

describe("setting values", () => {
	test("a member sets and clears a value of every type, and the timeline says so", async () => {
		const item = await newItem("Every type");
		const values = {
			[fields.text.id]: "Acme",
			[fields.number.id]: 4.5,
			[fields.date.id]: "2026-12-24",
			[fields.select.id]: optionId(fields.select, "High"),
			// Stored in the field's option order.
			[fields.multi.id]: [
				optionId(fields.multi, "Android"),
				optionId(fields.multi, "Web"),
			],
			[fields.person.id]: member.id,
			[fields.url.id]: "https://example.com/spec",
			[fields.checkbox.id]: true,
		};
		const updated = await member.client.issue.update({
			id: item.id,
			customFields: values,
		});
		const expected = {
			...values,
			[fields.multi.id]: [
				optionId(fields.multi, "Web"),
				optionId(fields.multi, "Android"),
			],
		};
		expect(updated.customFields).toEqual(expected);
		expect(
			(await member.client.issue.find({ issueId: item.id })).customFields,
		).toEqual(expected);

		expect(await fieldActivity(item.id)).toEqual([
			{
				fieldName: "Customer",
				fieldType: "text",
				oldValue: null,
				newValue: "Acme",
				reason: null,
			},
			{
				fieldName: "Score",
				fieldType: "number",
				oldValue: null,
				newValue: "4.5",
				reason: null,
			},
			{
				fieldName: "Launch",
				fieldType: "date",
				oldValue: null,
				newValue: "2026-12-24",
				reason: null,
			},
			{
				fieldName: "Severity",
				fieldType: "select",
				oldValue: null,
				newValue: "High",
				reason: null,
			},
			{
				fieldName: "Platforms",
				fieldType: "multi_select",
				oldValue: null,
				newValue: "Web, Android",
				reason: null,
			},
			{
				fieldName: "Reviewer",
				fieldType: "person",
				oldValue: null,
				newValue: "cv-member-2",
				reason: null,
			},
			{
				fieldName: "Spec",
				fieldType: "url",
				oldValue: null,
				newValue: "https://example.com/spec",
				reason: null,
			},
			{
				fieldName: "Signed off",
				fieldType: "checkbox",
				oldValue: null,
				newValue: "Yes",
				reason: null,
			},
		]);

		const cleared = await member.client.issue.update({
			id: item.id,
			customFields: Object.fromEntries(
				Object.keys(values).map((id) => [id, null]),
			),
		});
		expect(cleared.customFields).toEqual({});
		const log = await fieldActivity(item.id);
		expect(log).toHaveLength(16);
		expect(log.slice(8).every((entry) => entry.newValue === null)).toBe(true);
		expect(log[8]).toMatchObject({ fieldName: "Customer", oldValue: "Acme" });
	});

	test("an unchanged value logs nothing, and other fields keep theirs", async () => {
		const item = await newItem("Quiet", { [fields.text.id]: "Acme" });
		await member.client.issue.update({
			id: item.id,
			customFields: { [fields.text.id]: " Acme ", [fields.number.id]: 3 },
		});
		await member.client.issue.update({ id: item.id, title: "Renamed" });
		const found = await member.client.issue.find({ issueId: item.id });
		expect(found.customFields).toEqual({
			[fields.text.id]: "Acme",
			[fields.number.id]: 3,
		});
		expect((await fieldActivity(item.id)).map((e) => e.fieldName)).toEqual([
			"Customer",
			"Score",
		]);
	});

	test("an empty text or an empty multi select clears the value", async () => {
		const item = await newItem("Empties", {
			[fields.text.id]: "Acme",
			[fields.multi.id]: [optionId(fields.multi, "Web")],
		});
		const updated = await member.client.issue.update({
			id: item.id,
			customFields: { [fields.text.id]: "  ", [fields.multi.id]: [] },
		});
		expect(updated.customFields).toEqual({});
	});

	test("values that don't fit their field are refused, and nothing is written", async () => {
		const item = await newItem("Wrong values");
		const refuse = (customFields: Record<string, unknown>) =>
			expectCode(
				member.client.issue.update({
					id: item.id,
					title: "Should not stick",
					// biome-ignore lint/suspicious/noExplicitAny: wrong on purpose
					customFields: customFields as any,
				}),
				"BAD_REQUEST",
			);
		await refuse({ [fields.text.id]: 5 });
		await refuse({ [fields.text.id]: "x".repeat(1001) });
		await refuse({ [fields.number.id]: "5" });
		await refuse({ [fields.date.id]: "2026-02-30" });
		await refuse({ [fields.select.id]: "not-an-option" });
		await refuse({ [fields.multi.id]: [optionId(fields.select, "Low")] });
		await refuse({ [fields.person.id]: outsider.id });
		await refuse({ [fields.url.id]: "javascript:alert(1)" });
		await refuse({ [fields.checkbox.id]: "yes" });
		await refuse({ "no-such-field": "x" });
		await refuse({ [fields.text.id]: "Fine", [fields.number.id]: "bad" });

		const found = await member.client.issue.find({ issueId: item.id });
		expect(found.title).toBe("Wrong values");
		expect(found.customFields).toEqual({});
	});

	test("a field of another project is refused", async () => {
		const theirs = await admin.client.customFields.create({
			projectId: TARGET,
			name: "Elsewhere",
			type: "text",
		});
		const item = await newItem("Not mine");
		await expectCode(
			member.client.issue.update({
				id: item.id,
				customFields: { [theirs.id]: "x" },
			}),
			"BAD_REQUEST",
		);
	});

	test("creating an item takes values and logs them", async () => {
		const item = await newItem("Born with values", {
			[fields.select.id]: optionId(fields.select, "Low"),
			[fields.checkbox.id]: false,
			[fields.text.id]: null,
		});
		expect(item.customFields).toEqual({
			[fields.select.id]: optionId(fields.select, "Low"),
			[fields.checkbox.id]: false,
		});
		expect(await fieldActivity(item.id)).toEqual([
			{
				fieldName: "Severity",
				fieldType: "select",
				oldValue: null,
				newValue: "Low",
				reason: null,
			},
			{
				fieldName: "Signed off",
				fieldType: "checkbox",
				oldValue: null,
				newValue: "No",
				reason: null,
			},
		]);
	});

	test("a bad value on create creates nothing", async () => {
		const before = (await sql`SELECT COUNT(*) AS n FROM issue`)[0].n;
		await expectCode(
			newItem("Never", { [fields.number.id]: "many" }),
			"BAD_REQUEST",
		);
		expect((await sql`SELECT COUNT(*) AS n FROM issue`)[0].n).toBe(before);
	});

	test("the settings list counts how many items picked each option", async () => {
		const low = optionId(fields.select, "Low");
		const web = optionId(fields.multi, "Web");
		const ios = optionId(fields.multi, "iOS");
		await newItem("A", {
			[fields.select.id]: low,
			[fields.multi.id]: [web, ios],
		});
		await newItem("B", { [fields.select.id]: low, [fields.multi.id]: [web] });
		const trashed = await newItem("C", { [fields.select.id]: low });
		await member.client.issue.delete({ id: trashed.id });

		const list = await admin.client.customFields.find({ projectId: PROJECT });
		const byId = new Map(list.map((field) => [field.id, field]));
		expect(byId.get(fields.select.id)?.optionCounts).toEqual({ [low]: 2 });
		expect(byId.get(fields.multi.id)?.optionCounts).toEqual({
			[web]: 2,
			[ios]: 1,
		});
		expect(byId.get(fields.text.id)?.optionCounts).toEqual({});
	});
});

describe("copying and moving", () => {
	test("duplicating an item copies its values", async () => {
		const item = await newItem("Original", {
			[fields.text.id]: "Acme",
			[fields.multi.id]: [optionId(fields.multi, "iOS")],
		});
		const copy = await member.client.issue.duplicate({ id: item.id });
		const found = await member.client.issue.find({ issueId: copy.id });
		expect(found.customFields).toEqual(item.customFields);
		expect((await fieldActivity(copy.id)).map((e) => e.newValue)).toEqual([
			"Acme",
			"iOS",
		]);
	});

	test("a move keeps values whose field the target has, remaps options by name, and notes the rest", async () => {
		const target = {
			text: await admin.client.customFields.create({
				projectId: TARGET,
				name: "customer",
				type: "text",
			}),
			select: await admin.client.customFields.create({
				projectId: TARGET,
				name: "Severity",
				type: "select",
				options: ["high", "Medium"],
			}),
			multi: await admin.client.customFields.create({
				projectId: TARGET,
				name: "Platforms",
				type: "multi_select",
				options: ["Android", "Desktop", "Web"],
			}),
			// Same name, another type: dropped.
			number: await admin.client.customFields.create({
				projectId: TARGET,
				name: "Score",
				type: "text",
			}),
		};
		const item = await newItem("Traveller", {
			[fields.text.id]: "Acme",
			[fields.select.id]: optionId(fields.select, "High"),
			[fields.multi.id]: [
				optionId(fields.multi, "Web"),
				optionId(fields.multi, "iOS"),
				optionId(fields.multi, "Android"),
			],
			[fields.number.id]: 7,
			[fields.url.id]: "https://example.com",
		});
		const moved = await member.client.issue.move({
			id: item.id,
			projectId: TARGET,
		});
		expect(moved.customFields).toEqual({
			[target.text.id]: "Acme",
			[target.select.id]: optionId(target.select, "high"),
			[target.multi.id]: [
				optionId(target.multi, "Android"),
				optionId(target.multi, "Web"),
			],
		});
		const notes = (await fieldActivity(moved.id)).filter(
			(entry) => entry.reason === "moved",
		);
		expect(notes).toEqual([
			{
				fieldName: "Score",
				fieldType: "number",
				oldValue: "7",
				newValue: null,
				reason: "moved",
			},
			{
				fieldName: "Spec",
				fieldType: "url",
				oldValue: "https://example.com",
				newValue: null,
				reason: "moved",
			},
		]);
		expect(
			await sql`SELECT * FROM custom_field_value WHERE issueId = ${item.id}`,
		).toHaveLength(0);
	});
});
