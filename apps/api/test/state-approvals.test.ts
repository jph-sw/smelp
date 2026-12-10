import { beforeAll, describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";

// Imported dynamically so setup.ts points the database at a temp file first.
await import("./setup");
const { Auth } = await import("@smelp/auth");
const { DB } = await import("@smelp/db");
const { router } = await import("../src/router");
const { notificationsIdle } = await import("../src/lib/notifications");

const sql = new DB().sqlite;
const auth = new Auth();

const WORKSPACE = "approval_tests";
const PROJECT = "APR";

let userCount = 0;
async function createUser(name: string) {
	userCount += 1;
	const { session, user } = await auth.signUp(
		`apr-${name}-${userCount}@example.test`,
		name,
		`apr-${name}-${userCount}`,
		"correct-horse-battery",
	);
	const headers = new Headers({
		cookie: `auth_session=${session.authSessionToken}`,
	});
	return {
		id: user.id,
		client: createRouterClient(router, {
			context: { headers, ip: "198.51.100.10" },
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

const expectCode = (call: Promise<unknown>, code: string) =>
	expect(call).rejects.toMatchObject({ code });

let admin: User;
let author: User;
let approver: User;
let states: Record<string, string>;

const newItem = async (title: string, state = states["In Progress"]) =>
	author.client.issue.create({
		title,
		description: "",
		state: state as string,
		workspaceId: WORKSPACE,
		projectId: PROJECT,
	});

const awaiting = async (user: User) => {
	const result = await user.client.issues.search({
		workspaceId: WORKSPACE,
		query: "is:awaiting-my-approval",
	});
	return result.map((item) => item.id);
};

beforeAll(async () => {
	admin = await createUser("admin");
	author = await createUser("author");
	approver = await createUser("approver");
	await admin.client.workspace.create({ name: "Approval tests" });
	await admin.client.project.create({
		id: PROJECT,
		name: "Approvals",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: WORKSPACE,
	});
	for (const user of [author, approver]) {
		await addMember(WORKSPACE, user.id, "member");
		await addMember(PROJECT, user.id, "member");
	}
	const review = await admin.client.state.create({
		projectId: PROJECT,
		name: "Review",
		color: "#a855f7",
		group: "started",
	});
	// Review goes between In Progress and Done, like on a real board.
	const found = await admin.client.states.find({ projectId: PROJECT });
	const byName = new Map(found.map((state) => [state.name, state.id]));
	await admin.client.state.reorder({
		projectId: PROJECT,
		stateIds: ["Backlog", "Todo", "In Progress", "Review", "Done"].map(
			(name) => byName.get(name) as string,
		),
	});
	states = Object.fromEntries(byName);
	expect(states.Review).toBe(review.id);

	await admin.client.approvals.setRule({
		stateId: states.Review as string,
		required: 1,
		approverIds: [approver.id],
	});
});

describe("approval rules", () => {
	test("only a project admin sets them, with at least one approver", async () => {
		await expectCode(
			author.client.approvals.setRule({
				stateId: states.Done as string,
				required: 1,
				approverIds: [approver.id],
			}),
			"FORBIDDEN",
		);
		await expectCode(
			admin.client.approvals.setRule({
				stateId: states.Done as string,
				required: 1,
			}),
			"BAD_REQUEST",
		);
		const rules = await author.client.approvals.rules({ projectId: PROJECT });
		expect(rules).toEqual([
			{
				stateId: states.Review as string,
				required: 1,
				admins: false,
				approverIds: [approver.id],
			},
		]);
	});
});

describe("an item in a state that needs approval", () => {
	test("can't move on until the approver approves, then can", async () => {
		const item = await newItem("Needs sign-off");
		await author.client.issue.update({ id: item.id, state: states.Review });
		await notificationsIdle();

		const [notice] = await sql`
			SELECT type FROM notification WHERE userId = ${approver.id} AND issueId = ${item.id}
		`;
		expect(notice).toMatchObject({ type: "approval_requested" });
		expect(await awaiting(approver)).toContain(item.id);
		expect(await awaiting(author)).not.toContain(item.id);

		await expectCode(
			author.client.issue.update({ id: item.id, state: states.Done }),
			"PRECONDITION_FAILED",
		);
		await expectCode(
			author.client.issues.bulkUpdate({
				projectId: PROJECT,
				ids: [item.id],
				state: states.Done,
			}),
			"PRECONDITION_FAILED",
		);
		await expectCode(
			author.client.approvals.decide({
				issueId: item.id,
				decision: "approved",
			}),
			"FORBIDDEN",
		);

		const after = await approver.client.approvals.decide({
			issueId: item.id,
			decision: "approved",
		});
		expect(after).toMatchObject({ approved: 1, blockedReason: null });
		expect(await awaiting(approver)).not.toContain(item.id);

		await author.client.issue.update({ id: item.id, state: states.Done });
		const activity = await author.client.activity.findForIssue({
			issueId: item.id,
		});
		expect(
			activity
				.filter((entry) => entry.action !== "created")
				.map((entry) => [entry.action, entry.newValue]),
		).toEqual([
			["status_changed", states.Review as string],
			["issue.approval_decided", "approved"],
			["status_changed", states.Done as string],
		]);
	});

	test("declining takes a comment and blocks the move", async () => {
		const item = await newItem("Declined", states.Review);
		await expectCode(
			approver.client.approvals.decide({
				issueId: item.id,
				decision: "declined",
			}),
			"BAD_REQUEST",
		);
		await approver.client.approvals.decide({
			issueId: item.id,
			decision: "declined",
			comment: "Tests are missing",
		});
		await expect(
			author.client.issue.update({ id: item.id, state: states.Done }),
		).rejects.toThrow(/declined in Review/);
		const activity = await author.client.activity.findForIssue({
			issueId: item.id,
		});
		expect(activity.at(-1)).toMatchObject({
			action: "issue.approval_decided",
			newValue: "declined",
			newName: "Review",
			comment: "Tests are missing",
		});
	});

	test("moving back is allowed and resets the approvals", async () => {
		const item = await newItem("Back and forth", states.Review);
		await approver.client.approvals.decide({
			issueId: item.id,
			decision: "approved",
		});
		await author.client.issue.update({
			id: item.id,
			state: states["In Progress"],
		});
		await author.client.issue.update({ id: item.id, state: states.Review });
		expect(
			await author.client.approvals.find({ issueId: item.id }),
		).toMatchObject({ approved: 0, declined: 0 });
		await expectCode(
			author.client.issue.update({ id: item.id, state: states.Done }),
			"PRECONDITION_FAILED",
		);
	});

	test("project admins approve when the rule lets them", async () => {
		const qa = await admin.client.state.create({
			projectId: PROJECT,
			name: "QA",
			color: "#0ea5e9",
			group: "started",
		});
		await admin.client.approvals.setRule({
			stateId: qa.id,
			required: 1,
			admins: true,
		});
		const item = await newItem("Admin sign-off", qa.id);
		const approvals = await author.client.approvals.find({ issueId: item.id });
		expect(approvals?.approvers.map((a) => a.userId)).toEqual([admin.id]);
		expect(approvals?.canDecide).toBe(false);
		await admin.client.approvals.decide({
			issueId: item.id,
			decision: "approved",
		});
		await admin.client.approvals.setRule({ stateId: qa.id, required: null });
		expect(await author.client.approvals.find({ issueId: item.id })).toBeNull();
	});

	test("a state without a rule asks for nothing", async () => {
		const item = await newItem("No rule", states.Todo);
		expect(await author.client.approvals.find({ issueId: item.id })).toBeNull();
		await author.client.issue.update({ id: item.id, state: states.Done });
	});
});
