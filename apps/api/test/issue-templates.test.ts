import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "template_tests";
const PROJECT = "TPA";
const OTHER_PROJECT = "TPB";
const PRIVATE_PROJECT = "TPP";

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`tpl-${name}-${userCount}@example.test`,
		name,
		`tpl-${name}-${userCount}`,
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
let guest: User;
let outsider: User;

async function addMember(spaceId: string, userId: string, role: string) {
	await sql`INSERT INTO auth_space_member ${sql({
		id: crypto.randomUUID(),
		spaceId,
		userId,
		role,
		createdAt: Date.now(),
	})}`;
}

beforeAll(async () => {
	admin = await createUser("admin");
	member = await createUser("member");
	guest = await createUser("guest");
	outsider = await createUser("outsider");

	await admin.client.workspace.create({ name: "Template tests" });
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
	}
	for (const user of [member, guest, outsider]) {
		await addMember(WORKSPACE, user.id, "member");
	}
	await addMember(PROJECT, member.id, "member");
	await addMember(PROJECT, guest.id, "guest");
});

const names = async (projectId = PROJECT) =>
	(await guest.client.issueTemplates.find({ projectId })).map((t) => t.name);

describe("work item templates", () => {
	test("admins create, change and delete templates, listed by name", async () => {
		const label = await admin.client.labels.create({
			projectId: PROJECT,
			name: "needs-triage",
			color: "#ff0000",
		});
		const bug = await admin.client.issueTemplates.create({
			projectId: PROJECT,
			name: "  Bug report ",
			type: "bug",
			description: "## Steps\n\n## Expected\n\n## Actual",
			priority: "high",
			labelIds: [label.id, label.id],
		});
		expect(bug).toMatchObject({
			projectId: PROJECT,
			name: "Bug report",
			type: "bug",
			priority: "high",
			labelIds: [label.id],
		});
		const story = await admin.client.issueTemplates.create({
			projectId: PROJECT,
			name: "acceptance criteria",
			type: "story",
		});
		expect(story).toMatchObject({
			description: "",
			priority: "none",
			labelIds: [],
		});
		expect(await names()).toEqual(["acceptance criteria", "Bug report"]);

		const changed = await admin.client.issueTemplates.update({
			id: bug.id,
			description: "Steps",
			labelIds: [],
		});
		expect(changed).toMatchObject({
			name: "Bug report",
			type: "bug",
			priority: "high",
			description: "Steps",
			labelIds: [],
		});

		await admin.client.issueTemplates.delete({ id: story.id });
		await admin.client.issueTemplates.delete({ id: bug.id });
		expect(await names()).toEqual([]);
		await expectCode(
			admin.client.issueTemplates.delete({ id: bug.id }),
			"NOT_FOUND",
		);
		await admin.client.labels.delete({ id: label.id });
	});

	test("names are unique per project whatever their case", async () => {
		const first = await admin.client.issueTemplates.create({
			projectId: PROJECT,
			name: "Spike",
			type: "task",
		});
		await expectCode(
			admin.client.issueTemplates.create({
				projectId: PROJECT,
				name: "SPIKE",
				type: "story",
			}),
			"CONFLICT",
		);
		const other = await admin.client.issueTemplates.create({
			projectId: PROJECT,
			name: "Chore",
			type: "task",
		});
		await expectCode(
			admin.client.issueTemplates.update({ id: other.id, name: "spike" }),
			"CONFLICT",
		);
		const elsewhere = await admin.client.issueTemplates.create({
			projectId: OTHER_PROJECT,
			name: "Spike",
			type: "task",
		});
		for (const template of [first, other, elsewhere]) {
			await admin.client.issueTemplates.delete({ id: template.id });
		}
	});

	test("labels come from the template's project and drop off when deleted", async () => {
		const foreign = await admin.client.labels.create({
			projectId: OTHER_PROJECT,
			name: "foreign",
			color: "#00ff00",
		});
		await expectCode(
			admin.client.issueTemplates.create({
				projectId: PROJECT,
				name: "Foreign labels",
				type: "task",
				labelIds: [foreign.id],
			}),
			"BAD_REQUEST",
		);
		expect(await names()).toEqual([]);

		const local = await admin.client.labels.create({
			projectId: PROJECT,
			name: "local",
			color: "#0000ff",
		});
		const template = await admin.client.issueTemplates.create({
			projectId: PROJECT,
			name: "Local labels",
			type: "task",
			labelIds: [local.id],
		});
		await expectCode(
			admin.client.issueTemplates.update({
				id: template.id,
				labelIds: [foreign.id],
			}),
			"BAD_REQUEST",
		);
		await admin.client.labels.delete({ id: local.id });
		const [after] = await admin.client.issueTemplates.find({
			projectId: PROJECT,
		});
		expect(after?.labelIds).toEqual([]);
		await admin.client.issueTemplates.delete({ id: template.id });
		await admin.client.labels.delete({ id: foreign.id });
	});

	test("only project admins manage templates, and readers of the project see them", async () => {
		const template = await admin.client.issueTemplates.create({
			projectId: PROJECT,
			name: "Visible",
			type: "task",
		});
		for (const user of [member, guest]) {
			await expectCode(
				user.client.issueTemplates.create({
					projectId: PROJECT,
					name: "Nope",
					type: "task",
				}),
				"FORBIDDEN",
			);
			await expectCode(
				user.client.issueTemplates.update({ id: template.id, name: "Nope" }),
				"FORBIDDEN",
			);
			await expectCode(
				user.client.issueTemplates.delete({ id: template.id }),
				"FORBIDDEN",
			);
		}
		await expect(
			outsider.client.issueTemplates.delete({ id: template.id }),
		).rejects.toThrow();
		expect(
			(await guest.client.issueTemplates.find({ projectId: PROJECT })).map(
				(t) => t.name,
			),
		).toEqual(["Visible"]);

		const hidden = await admin.client.issueTemplates.create({
			projectId: PRIVATE_PROJECT,
			name: "Hidden",
			type: "task",
		});
		await expectCode(
			outsider.client.issueTemplates.find({ projectId: PRIVATE_PROJECT }),
			"NOT_FOUND",
		);
		await expectCode(
			outsider.client.issueTemplates.delete({ id: hidden.id }),
			"NOT_FOUND",
		);
		await admin.client.issueTemplates.delete({ id: template.id });
	});
});
