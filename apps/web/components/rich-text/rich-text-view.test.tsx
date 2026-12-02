import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "#/test/dom";
import { RichTextView } from "./rich-text-view";
import { WorkItemKeyLinksProvider } from "./work-item-key-links";

// Loaded after the DOM exists, because the API client reads the window's origin.
const { workItemKeyLinksQueryOptions } = await import("#/lib/data/issue");

const link = (id: string) => ({
	id,
	title: `Item ${id}`,
	workspaceId: "team",
	stateName: "Todo",
	stateColor: "#112233",
});

describe("RichTextView work item keys", () => {
	afterEach(() => {
		cleanup();
		(
			globalThis.fetch as unknown as { mockRestore?: () => void }
		).mockRestore?.();
	});

	test("shows links for the keys the API resolved, outside a router too", async () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { staleTime: Infinity } },
		});
		queryClient.setQueryData(
			workItemKeyLinksQueryOptions({ keys: ["AB-1", "CD-2"] }).queryKey,
			[link("AB-1")],
		);
		render(
			<QueryClientProvider client={queryClient}>
				<RichTextView
					value="blocked by AB-1 and CD-2, not `AB-1`"
					aria-label="Comment"
				/>
			</QueryClientProvider>,
		);
		const anchor = await waitFor(() =>
			screen.getByRole("link", { name: "AB-1" }),
		);
		expect(anchor.getAttribute("href")).toBe("/team/browse/AB-1");
		expect(screen.getAllByRole("link")).toHaveLength(1);
	});

	test("thirty comments in one provider resolve their keys in one request", async () => {
		const requests: string[][] = [];
		spyOn(globalThis, "fetch").mockImplementation((async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const request = new Request(input, init);
			if (!request.url.includes("resolveKeys")) return Response.json({});
			const { json } = (await request.json()) as {
				json: { keys: string[] };
			};
			requests.push(json.keys);
			return Response.json({ json: json.keys.map(link) });
		}) as typeof fetch);

		render(
			<QueryClientProvider client={new QueryClient()}>
				<WorkItemKeyLinksProvider>
					{Array.from({ length: 30 }, (_, i) => `XY-${i}`).map((key) => (
						<RichTextView
							key={key}
							value={`see ${key} and AB-1`}
							aria-label={`Comment on ${key}`}
						/>
					))}
				</WorkItemKeyLinksProvider>
			</QueryClientProvider>,
		);

		await waitFor(() =>
			expect(screen.getAllByRole("link", { name: "XY-29" })).toHaveLength(1),
		);
		expect(requests).toHaveLength(1);
		expect(requests[0]).toHaveLength(31);
		expect(screen.getAllByRole("link", { name: "AB-1" })).toHaveLength(30);
	});
});

describe("RichTextView links", () => {
	afterEach(cleanup);

	test("renders a javascript: link hidden by a tab without an href", () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<RichTextView
					value={
						"[click](<java\tscript:alert(1)>) and [ok](https://example.com)"
					}
					aria-label="Comment"
				/>
			</QueryClientProvider>,
		);
		const links = screen.getAllByRole("link");
		expect(links.map((link) => link.getAttribute("href"))).toEqual([
			"https://example.com",
		]);
		expect(screen.getByText(/click/)).toBeTruthy();
	});
});
