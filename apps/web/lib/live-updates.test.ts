import { expect, test } from "bun:test";
import type { LiveEvent } from "@smelp/api";
import { QueryClient } from "@tanstack/react-query";
import { forgetDeleted, isAffected, startLiveUpdates } from "./live-updates";

const moved: LiveEvent = {
	kind: "issue.status_changed",
	workspaceId: "w1",
	projectId: "ABC",
	itemIds: ["ABC-12"],
};

test("refreshes the item, its project and workspace-wide lists", () => {
	const affected = (key: unknown[]) => isAffected(key, [moved]);
	expect(affected(["issues", "ABC"])).toBe(true);
	expect(affected(["issue", "ABC-12"])).toBe(true);
	expect(affected(["comments", "ABC-12"])).toBe(true);
	expect(affected(["states", "ABC"])).toBe(true);
	expect(affected(["notifications", "w1"])).toBe(true);
	expect(affected(["notification-count", "w1"])).toBe(true);
	expect(affected(["my-issues", "w1"])).toBe(true);
	expect(affected(["work-item-key-links", ["ABC-12", "XYZ-1"]])).toBe(true);
});

test("leaves other projects, other items and the account alone", () => {
	const affected = (key: unknown[]) => isAffected(key, [moved]);
	expect(affected(["issues", "XYZ"])).toBe(false);
	expect(affected(["issue", "ABC-13"])).toBe(false);
	expect(affected(["auth", "me"])).toBe(false);
	expect(affected(["api-tokens"])).toBe(false);
	// A key's first part names the query, not a project.
	expect(affected(["ABC"])).toBe(false);
});

test("refreshes the workspace's people after a member change", () => {
	const removed: LiveEvent = {
		kind: "workspace.member_removed",
		workspaceId: "w1",
		projectId: null,
		itemIds: [],
	};
	const affected = (key: unknown[]) => isAffected(key, [removed]);
	expect(affected(["workspace-members", "w1"])).toBe(true);
	expect(affected(["workspace-invites", "w1"])).toBe(true);
	expect(affected(["project-members", "ABC"])).toBe(true);
	expect(affected(["projects", "w1"])).toBe(true);
	expect(affected(["workspaces"])).toBe(true);
	expect(affected(["workspace-members", "w2"])).toBe(false);
	expect(affected(["issues", "ABC"])).toBe(false);
});

test("refreshes a deleted project's board and the projects list", () => {
	const deleted: LiveEvent = {
		kind: "project.deleted",
		workspaceId: "w1",
		projectId: "ABC",
		itemIds: [],
	};
	const affected = (key: unknown[]) => isAffected(key, [deleted]);
	expect(affected(["issues", "ABC"])).toBe(true);
	expect(affected(["project", "ABC"])).toBe(true);
	expect(affected(["projects", "w1"])).toBe(true);
	expect(affected(["workspace-members", "w1"])).toBe(false);
});

test("forgets what's cached for a deleted project, so its pages show it's gone", async () => {
	const queryClient = new QueryClient();
	for (const key of [
		["project", "ABC"],
		["issues", "ABC"],
		["issue", "ABC-12"],
		["issues", "ABCD"],
		["issue", "ABCD-1"],
		["projects", "w1"],
	]) {
		queryClient.setQueryData(key, "cached");
	}
	forgetDeleted(queryClient, [
		{
			kind: "project.deleted",
			workspaceId: "w1",
			projectId: "ABC",
			itemIds: [],
		},
	]);
	const cached = (key: unknown[]) =>
		queryClient.getQueryData(key) !== undefined;
	expect(cached(["project", "ABC"])).toBe(false);
	expect(cached(["issues", "ABC"])).toBe(false);
	expect(cached(["issue", "ABC-12"])).toBe(false);
	expect(cached(["issues", "ABCD"])).toBe(true);
	expect(cached(["issue", "ABCD-1"])).toBe(true);
	expect(cached(["projects", "w1"])).toBe(true);
});

test("forgets a deleted workspace and its projects", async () => {
	const queryClient = new QueryClient();
	queryClient.setQueryData(["projects", "w1"], [{ id: "ABC" }]);
	queryClient.setQueryData(["workspace-members", "w1"], "cached");
	queryClient.setQueryData(["issue", "ABC-1"], "cached");
	queryClient.setQueryData(["workspace-members", "w2"], "cached");
	forgetDeleted(queryClient, [
		{
			kind: "workspace.deleted",
			workspaceId: "w1",
			projectId: null,
			itemIds: [],
		},
	]);
	await Bun.sleep(0);
	const cached = (key: unknown[]) =>
		queryClient.getQueryData(key) !== undefined;
	expect(cached(["projects", "w1"])).toBe(false);
	expect(cached(["workspace-members", "w1"])).toBe(false);
	expect(cached(["issue", "ABC-1"])).toBe(false);
	expect(cached(["workspace-members", "w2"])).toBe(true);
});

class FakeSource {
	static opened: FakeSource[] = [];
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;
	closed = false;
	listeners = new Map<string, (message: MessageEvent<string>) => void>();
	constructor(readonly url: string) {
		FakeSource.opened.push(this);
	}
	addEventListener(
		type: string,
		listener: (message: MessageEvent<string>) => void,
	) {
		this.listeners.set(type, listener);
	}
	close() {
		this.closed = true;
	}
	send(event: LiveEvent) {
		this.listeners.get("change")?.(
			new MessageEvent("change", { data: JSON.stringify(event) }),
		);
	}
}

const open = (url: string) => new FakeSource(url) as unknown as EventSource;

test("refetches what an event touches, in one batch", async () => {
	FakeSource.opened = [];
	const queryClient = new QueryClient();
	queryClient.setQueryData(["issues", "ABC"], []);
	queryClient.setQueryData(["issues", "XYZ"], []);
	const stop = startLiveUpdates(queryClient, "w1", open);
	const source = FakeSource.opened[0] as FakeSource;
	expect(source.url).toBe("/api/live?workspace=w1");

	source.send(moved);
	await Bun.sleep(150);
	const stale = (key: unknown[]) =>
		queryClient.getQueryState(key)?.isInvalidated;
	expect(stale(["issues", "ABC"])).toBe(true);
	expect(stale(["issues", "XYZ"])).toBe(false);

	stop();
	expect(source.closed).toBe(true);
});

test("reconnects after an error and catches up on what it missed", async () => {
	FakeSource.opened = [];
	const queryClient = new QueryClient();
	queryClient.setQueryData(["issues", "XYZ"], []);
	const stop = startLiveUpdates(queryClient, "w1", open);
	const first = FakeSource.opened[0] as FakeSource;

	first.onerror?.();
	expect(first.closed).toBe(true);
	await Bun.sleep(1100);
	const second = FakeSource.opened[1] as FakeSource;
	expect(second).toBeDefined();
	second.onopen?.();
	expect(queryClient.getQueryState(["issues", "XYZ"])?.isInvalidated).toBe(
		true,
	);
	stop();
});
