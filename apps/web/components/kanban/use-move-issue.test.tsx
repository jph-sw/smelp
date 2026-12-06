import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { tables } from "@smelp/db";
import {
	QueryClient,
	QueryClientProvider,
	useQuery,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { cyclesQueryOptions } from "#/lib/data/cycle";
import { issuesQueryOptions } from "#/lib/data/issue";
import { act, cleanup, renderHook, waitFor } from "#/test/dom";
import { useMoveIssue } from "./use-move-issue";

const item = (id: string, state: string, rank: string) => ({
	...({
		id,
		title: `Title of ${id}`,
		type: "task",
		state,
		priority: "none",
		assignee: null,
		dueDate: null,
		rank,
		cycleId: null,
		estimate: null,
		updatedAt: 0,
	} as tables["issue"]),
	labelIds: [] as string[],
	blockedBy: [],
	subItems: null,
	customFields: {},
	fixReleaseIds: [],
	affectsReleaseIds: [],
});

let server: ReturnType<typeof item>[];
let failUpdates: boolean;
let gate: Promise<void> | undefined;
let requested: string[];

beforeEach(() => {
	server = [item("WEB-1", "todo", "a"), item("WEB-2", "todo", "b")];
	failUpdates = false;
	gate = undefined;
	requested = [];
	spyOn(globalThis, "fetch").mockImplementation((async (request: Request) => {
		const { pathname } = new URL(request.url);
		requested.push(pathname);
		const reply = (json: unknown, status = 200) =>
			new Response(JSON.stringify({ json }), {
				status,
				headers: { "content-type": "application/json" },
			});
		if (pathname === "/rpc/issue/update") {
			const { json } = await request.json();
			await gate;
			if (failUpdates) return reply({ message: "Nope" }, 500);
			server = server.map((issue) =>
				issue.id === json.id ? { ...issue, state: json.state } : issue,
			);
			return reply(server.find((issue) => issue.id === json.id));
		}
		if (pathname === "/rpc/issues/find") return reply(server);
		return reply([]);
	}) as typeof fetch);
});

afterEach(() => {
	cleanup();
	(globalThis.fetch as unknown as { mockRestore: () => void }).mockRestore();
});

// The board keeps the list and the cycles on screen while cards move.
function renderBoard() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { staleTime: Infinity, retry: false } },
	});
	queryClient.setQueryData(issuesQueryOptions({ projectId: "p1" }).queryKey, [
		...server,
	]);
	queryClient.setQueryData(
		cyclesQueryOptions({ projectId: "p1" }).queryKey,
		[],
	);
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	const { result } = renderHook(
		() => {
			const issues = useQuery(issuesQueryOptions({ projectId: "p1" }));
			useQuery(cyclesQueryOptions({ projectId: "p1" }));
			return { move: useMoveIssue("p1"), issues: issues.data };
		},
		{ wrapper },
	);
	return { queryClient, result };
}

async function moveBothAtOnce() {
	const board = renderBoard();
	let open = () => {};
	gate = new Promise((done) => {
		open = done;
	});
	requested.length = 0;
	act(() => {
		board.result.current.move({ id: "WEB-1", state: "done" });
		board.result.current.move({ id: "WEB-2", state: "done" });
	});
	await waitFor(() =>
		expect(
			requested.filter((pathname) => pathname === "/rpc/issue/update"),
		).toHaveLength(2),
	);
	await act(async () => open());
	await waitFor(() =>
		expect(
			board.queryClient.isMutating() + board.queryClient.isFetching(),
		).toBe(0),
	);
	return board;
}

const count = (path: string) =>
	requested.filter((pathname) => pathname === path).length;

describe("useMoveIssue", () => {
	test("two moves that answer together refetch the list and the cycles once", async () => {
		const { result } = await moveBothAtOnce();
		expect(count("/rpc/issues/find")).toBe(1);
		expect(count("/rpc/cycles/find")).toBe(1);
		expect(result.current.issues?.map((issue) => issue.state)).toEqual([
			"done",
			"done",
		]);
	});

	test("two failed moves that answer together end on the saved order", async () => {
		failUpdates = true;
		const { result } = await moveBothAtOnce();
		expect(count("/rpc/issues/find")).toBe(1);
		expect(result.current.issues?.map((issue) => issue.state)).toEqual([
			"todo",
			"todo",
		]);
	});
});
