import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "custom_search_tests";
const PROJECT = "CSA";
const OTHER = "CSB";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`cs-${userCount}@example.test`,
		name,
		`cs-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.16" },
		}),
	};
}
type User = Awaited<ReturnType<typeof createUser>>;

let admin: User;
let reviewer: User;
const firstState: Record<string, string> = {};
const keys: Record<string, string> = {};
type Field = Awaited<ReturnType<User["client"]["customFields"]["create"]>>;
const fields: Record<string, Field> = {};

const optionId = (field: Field | undefined, name: string) =>
	field?.options.find((option) => option.name === name)?.id ?? "";

async function newItem(
	projectId: string,
	title: string,
	customFields: Record<string, unknown> = {},
) {
	const issue = await admin.client.issue.create({
		title,
		description: "",
		state: firstState[projectId] ?? "",
		workspaceId: WORKSPACE,
		projectId,
		// biome-ignore lint/suspicious/noExplicitAny: the API checks the values
		customFields: customFields as any,
	});
	keys[title] = issue.id;
}

const search = (query: string) =>
	admin.client.issues.search({ workspaceId: WORKSPACE, query });
const titlesFor = async (query: string) =>
	(await search(query)).map((result) => result.title).sort();

beforeAll(async () => {
	admin = await createUser("admin");
	reviewer = await createUser("Rita Reviewer");
	await admin.client.workspace.create({ name: "Custom search tests" });
	for (const id of [PROJECT, OTHER]) {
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
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId: WORKSPACE,
		userId: reviewer.id,
		role: "member",
		createdAt: Date.now(),
	})}`;
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId: PROJECT,
		userId: reviewer.id,
		role: "member",
		createdAt: Date.now(),
	})}`;

	const make = (
		projectId: string,
		name: string,
		type: Field["type"],
		options: string[] = [],
	) => admin.client.customFields.create({ projectId, name, type, options });
	fields.customer = await make(PROJECT, "Customer", "text");
	fields.tier = await make(PROJECT, "Customer tier", "select", [
		"Gold",
		"Silver",
	]);
	fields.platforms = await make(PROJECT, "Platforms", "multi_select", [
		"Web",
		"iOS",
	]);
	fields.reviewer = await make(PROJECT, "Reviewer", "person");
	fields.signed = await make(PROJECT, "Signed off", "checkbox");
	fields.score = await make(PROJECT, "Score", "number");
	fields.launch = await make(PROJECT, "Launch", "date");
	// The same name in another project, with a different option.
	fields.otherTier = await make(OTHER, "Customer tier", "select", ["Platinum"]);

	await newItem(PROJECT, "Acme gold", {
		[fields.customer.id]: "Acme",
		[fields.tier.id]: optionId(fields.tier, "Gold"),
		[fields.platforms.id]: [
			optionId(fields.platforms, "Web"),
			optionId(fields.platforms, "iOS"),
		],
		[fields.reviewer.id]: reviewer.id,
		[fields.signed.id]: true,
		[fields.score.id]: 3,
		[fields.launch.id]: "2026-11-01",
	});
	await newItem(PROJECT, "Acme Corp silver", {
		[fields.customer.id]: "Acme Corp",
		[fields.tier.id]: optionId(fields.tier, "Silver"),
		[fields.platforms.id]: [optionId(fields.platforms, "iOS")],
		[fields.signed.id]: false,
		[fields.score.id]: 7.5,
	});
	await newItem(PROJECT, "No values");
	await newItem(OTHER, "Platinum elsewhere", {
		[fields.otherTier.id]: optionId(fields.otherTier, "Platinum"),
	});
});

describe("issues.search field:", () => {
	test("matches text exactly, ignoring case, and quoted values", async () => {
		expect(await titlesFor("field:Customer=acme")).toEqual(["Acme gold"]);
		expect(await titlesFor('field:customer="Acme Corp"')).toEqual([
			"Acme Corp silver",
		]);
	});

	test("matches select and multi select options by name", async () => {
		expect(await titlesFor('field:"Customer tier"=gold')).toEqual([
			"Acme gold",
		]);
		expect(await titlesFor("field:Platforms=iOS")).toEqual([
			"Acme Corp silver",
			"Acme gold",
		]);
		expect(await titlesFor("field:Platforms=web")).toEqual(["Acme gold"]);
	});

	test("a name several projects share matches each project's own options", async () => {
		expect(await titlesFor('field:"Customer tier"=Platinum')).toEqual([
			"Platinum elsewhere",
		]);
	});

	test("the same field twice matches either value, different fields all apply", async () => {
		expect(
			await titlesFor(
				'field:"Customer tier"=Gold field:"Customer tier"=Silver',
			),
		).toEqual(["Acme Corp silver", "Acme gold"]);
		expect(
			await titlesFor('field:"Customer tier"=Silver field:Platforms=Web'),
		).toEqual([]);
	});

	test("matches people by name, email and me", async () => {
		expect(await titlesFor('field:Reviewer="Rita Reviewer"')).toEqual([
			"Acme gold",
		]);
		const [email] = (await sql`
			SELECT email FROM auth_user WHERE id = ${reviewer.id}
		`) as { email: string }[];
		expect(await titlesFor(`field:Reviewer=${email?.email}`)).toEqual([
			"Acme gold",
		]);
		expect(await titlesFor("field:Reviewer=me")).toEqual([]);
	});

	test("matches numbers, days and checkboxes, an unset box counting as unchecked", async () => {
		expect(await titlesFor("field:Score=7.5")).toEqual(["Acme Corp silver"]);
		expect(await titlesFor("field:Launch=2026-11-01")).toEqual(["Acme gold"]);
		expect(await titlesFor('field:"Signed off"=yes')).toEqual(["Acme gold"]);
		expect(await titlesFor('field:"Signed off"=no')).toEqual([
			"Acme Corp silver",
			"No values",
		]);
	});

	test("a minus leaves out what the field matches, keeping items without a value", async () => {
		expect(await titlesFor("project:CSA -field:Customer=Acme")).toEqual([
			"Acme Corp silver",
			"No values",
		]);
	});

	test("reports an unknown field, option, person or value", async () => {
		const reject = (query: string, message: string) =>
			expect(search(query)).rejects.toMatchObject({
				code: "BAD_REQUEST",
				message,
			});
		await reject("field:Nope=1", "No project here has a field named “Nope”.");
		await reject(
			'field:"Customer tier"=Bronze',
			"“Customer tier” has no option named “Bronze”. Its options are Gold, Silver, Platinum.",
		);
		await reject(
			"field:Reviewer=Nobody",
			"No member of this workspace is named “Nobody”.",
		);
		await reject(
			"field:Score=lots",
			"“Score” holds a number, so give one, like field:Score=3.",
		);
		await reject(
			'field:"Signed off"=maybe',
			'“Signed off” is a checkbox, so give yes or no, like field:"Signed off"=yes.',
		);
		await reject(
			"field:Customer",
			'Write field: as a field\'s name, = and a value, like field:Customer=Acme, quoting a name or value with spaces, like field:"Customer tier"=Gold.',
		);
	});
});

describe("issues.find", () => {
	test("returns each item's custom field values", async () => {
		const { items } = await admin.client.issues.find({ projectId: PROJECT });
		const gold = items.find((item) => item.id === keys["Acme gold"]);
		expect(gold?.customFields).toMatchObject({
			[fields.customer?.id ?? ""]: "Acme",
			[fields.signed?.id ?? ""]: true,
		});
		const empty = items.find((item) => item.id === keys["No values"]);
		expect(empty?.customFields).toEqual({});
	});
});
