import { spyOn } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { routeTree } from "#/src/routeTree.gen";
import { act, render, userEvent } from "./dom";

// What a procedure answers: a value, or an error the client throws as an
// ORPCError, like `{ status: 401, code: "UNAUTHORIZED" }`.
export type RpcReply = unknown | RpcError;
export class RpcError {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly message = code,
	) {}
}
export type RpcHandler = (input: unknown) => RpcReply | Promise<RpcReply>;

// A fake API for the whole app, keyed by procedure path without "/rpc/", like
// "auth/signIn". Every call is recorded, and a procedure with no handler fails
// the request loudly instead of returning a shape the page never expects.
export function fakeApi(handlers: Record<string, RpcHandler>) {
	const calls: { procedure: string; input: unknown }[] = [];
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
		request: Request,
	) => {
		const { pathname } = new URL(request.url);
		const procedure = pathname.replace(/^\/rpc\//, "");
		const body = request.method === "GET" ? undefined : await request.text();
		const input = body ? JSON.parse(body).json : undefined;
		calls.push({ procedure, input });
		const handler = handlers[procedure];
		const reply = handler
			? await handler(input)
			: new RpcError(500, "UNHANDLED", `No fake for ${procedure}`);
		const error = reply instanceof RpcError;
		const json = error
			? {
					defined: false,
					code: reply.code,
					status: reply.status,
					message: reply.message,
				}
			: reply;
		return new Response(JSON.stringify({ json: json ?? null }), {
			status: error ? reply.status : 200,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch);
	return {
		calls,
		inputsTo: (procedure: string) =>
			calls.filter((call) => call.procedure === procedure).map((c) => c.input),
		restore: () => fetchSpy.mockRestore(),
	};
}

// Renders the real route tree at a path, the way main.tsx does but in memory.
export async function renderApp(path: string) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const router = createRouter({
		routeTree,
		context: { queryClient, user: null },
		history: createMemoryHistory({ initialEntries: [path] }),
		defaultPendingMs: 0,
	});
	await act(() => router.load());
	render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	return { router, queryClient, user: userEvent.setup() };
}
