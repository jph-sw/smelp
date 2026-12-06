import { fakeApi, type RpcHandler } from "#/test/app";

// A signed-in member of workspace "team" with one project, "WEB", for the
// tests that open workspace pages.
export const me = {
	id: "user-1",
	email: "ada@example.test",
	displayName: "Ada",
	fullName: "Ada Lovelace",
	emailVerificationPending: false,
};

export const states = [
	{
		id: "todo",
		name: "Todo",
		color: "#888888",
		group: "unstarted",
		isDefault: true,
		rank: "a",
	},
	{
		id: "done",
		name: "Done",
		color: "#00aa00",
		group: "completed",
		isDefault: false,
		rank: "b",
	},
];

export type FakeIssue = Record<string, unknown> & { id: string; title: string };

export const workItem = (id: string, fields: Partial<FakeIssue> = {}) => ({
	id,
	projectId: "WEB",
	title: `Title of ${id}`,
	description: "",
	type: "task",
	state: "todo",
	priority: "none",
	assignee: null,
	dueDate: null,
	estimate: null,
	cycleId: null,
	moduleId: null,
	parentId: null,
	rank: id,
	labelIds: [],
	customFields: {},
	fixReleaseIds: [],
	affectsReleaseIds: [],
	createdAt: 0,
	updatedAt: 0,
	...fields,
});

const empty = [
	"links/find",
	"githubRefs/find",
	"activity/findForIssue",
	"attachments/find",
	"issueRelations/find",
	"modules/find",
	"cycles/find",
	"labels/find",
	"customFields/find",
	"releases/find",
	"savedViews/find",
	"savedSearches/find",
	"dashboards/find",
];

// `issues` is read on every call, so a handler can replace its items.
export function workspaceApi(
	issues: { items: FakeIssue[] },
	overrides: Record<string, RpcHandler> = {},
) {
	const byId = (input: unknown) =>
		issues.items.find(
			(item) => item.id === (input as { issueId: string }).issueId,
		);
	return fakeApi({
		"auth/session": () => ({ user: me }),
		"workspace/find": () => ({
			id: "team",
			name: "Team",
			viewerAccess: "member",
		}),
		"workspaceMembers/find": () => [{ userId: me.id, role: "member" }],
		"workspaces/find": () => [{ id: "team", name: "Team" }],
		"projects/find": () => [
			{
				id: "WEB",
				name: "Web",
				isMember: true,
				isArchived: false,
				role: "member",
			},
		],
		"project/find": () => ({
			id: "WEB",
			name: "Web",
			archivedAt: null,
			workspaceId: "team",
		}),
		"projectMembers/find": () => [
			{
				userId: me.id,
				role: "member",
				displayName: me.displayName,
				fullName: me.fullName,
				email: me.email,
			},
		],
		"issue/find": byId,
		"issues/find": () => ({ items: issues.items, next: null }),
		"comments/find": () => ({ items: [], next: null }),
		"states/find": () => states,
		"issue/watchers": () => ({ watching: false, watchers: [] }),
		"notifications/countUnread": () => 0,
		"notifications/markReadForIssue": () => null,
		"attachments/limits": () => ({ maxBytes: 10_000_000 }),
		"dashboards/home": () => ({
			dashboard: null,
			source: null,
			overview: false,
			workspaceDefault: null,
		}),
		...Object.fromEntries(empty.map((procedure) => [procedure, () => []])),
		"issue/update": (input) => {
			const { id, ...changes } = input as { id: string };
			issues.items = issues.items.map((item) =>
				item.id === id ? { ...item, ...changes } : item,
			);
			return issues.items.find((item) => item.id === id);
		},
		...overrides,
	});
}
