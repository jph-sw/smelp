import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { forgetWorkspace } from "./forget-workspace";

test("forgets the workspace and its projects, and keeps everything else", () => {
	const queryClient = new QueryClient();
	const set = (key: unknown[]) => queryClient.setQueryData(key, "cached");
	queryClient.setQueryData(["projects", "w1"], [{ id: "p1" }]);
	set(["workspace", "w1"]);
	set(["workspace-members", "w1"]);
	set(["project", "p1"]);
	set(["project-members", "p1", "available"]);
	set(["issues", "p1"]);
	set(["workspace", "w2"]);
	set(["project", "p2"]);
	set(["workspaces", "u1"]);
	set(["auth", "me"]);

	forgetWorkspace(queryClient, "w1");

	const left = queryClient
		.getQueryCache()
		.getAll()
		.map((query) => query.queryKey.join("/"))
		.sort();
	expect(left).toEqual([
		"auth/me",
		"project/p2",
		"workspace/w2",
		"workspaces/u1",
	]);
});
