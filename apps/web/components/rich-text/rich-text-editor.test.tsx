import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, userEvent, waitFor } from "#/test/dom";
import { RichTextEditor } from "./rich-text-editor";

// Loaded after the DOM exists, because the API client reads the window's origin.
const { attachmentLimitsQueryOptions, workItemKeyLinksQueryOptions } =
	await import("#/lib/data/issue");

describe("RichTextEditor work item keys", () => {
	afterEach(cleanup);

	test("shows links for the keys the API resolved, outside a router too", async () => {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { staleTime: Infinity } },
		});
		queryClient.setQueryData(
			workItemKeyLinksQueryOptions({ keys: ["AB-1", "CD-2"] }).queryKey,
			[
				{
					id: "AB-1",
					title: "Fix login",
					workspaceId: "team",
					stateName: "Todo",
					stateColor: "#112233",
				},
			],
		);
		render(
			<QueryClientProvider client={queryClient}>
				<RichTextEditor
					value="blocked by AB-1 and CD-2, not `AB-1`"
					editable={false}
					aria-label="Comment"
				/>
			</QueryClientProvider>,
		);
		const link = await waitFor(() =>
			screen.getByRole("link", { name: "AB-1" }),
		);
		expect(link.getAttribute("href")).toBe("/team/browse/AB-1");
		expect(screen.getAllByRole("link")).toHaveLength(1);
	});
});

describe("RichTextEditor links", () => {
	afterEach(cleanup);

	test("renders a javascript: link hidden by a tab without an href", () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<RichTextEditor
					value={
						"[click](<java\tscript:alert(1)>) and [ok](https://example.com)"
					}
					editable={false}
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

describe("RichTextEditor uploads", () => {
	afterEach(() => {
		cleanup();
		(
			globalThis.fetch as unknown as { mockRestore?: () => void }
		).mockRestore?.();
	});

	// Tiptap keeps a destroyed editor's state and applies late transactions to it,
	// so an upload that ends after the editor is gone still lands in the value.
	test("an upload that finishes after the editor unmounts throws nothing and still commits", async () => {
		const commits: string[] = [];
		const queryClient = new QueryClient({
			defaultOptions: { queries: { staleTime: Infinity } },
		});
		queryClient.setQueryData(attachmentLimitsQueryOptions.queryKey, {
			maxBytes: 1_000_000,
		});
		let finish = (_response: Response) => {};
		const uploaded = new Promise<Response>((resolve) => {
			finish = resolve;
		});
		spyOn(globalThis, "fetch").mockImplementation((async (
			input: RequestInfo | URL,
		) => {
			if (String(input).includes("/api/attachments?")) return uploaded;
			return Response.json([]);
		}) as typeof fetch);
		const errors: unknown[] = [];
		const onError = (error: unknown) => errors.push(error);
		process.on("unhandledRejection", onError);
		try {
			const { unmount } = render(
				<QueryClientProvider client={queryClient}>
					<RichTextEditor
						value=""
						issueId="issue-1"
						onCommit={(markdown) => commits.push(markdown)}
						aria-label="Description"
					/>
				</QueryClientProvider>,
			);
			const picker = screen.getByLabelText("Upload images", {
				selector: "input",
			}) as HTMLInputElement;
			await userEvent.upload(
				picker,
				new File(["png"], "shot.png", { type: "image/png" }),
			);
			await waitFor(() =>
				expect(globalThis.fetch).toHaveBeenCalledWith(
					expect.stringContaining("/api/attachments?"),
					expect.anything(),
				),
			);
			// Leaving the editor mid-upload holds its commit until the upload ends.
			act(() => screen.getByRole("textbox").blur());
			unmount();
			// Tiptap destroys an unmounted editor on a timer.
			await new Promise((resolve) => setTimeout(resolve, 20));
			finish(
				Response.json({
					id: "att-1",
					name: "shot.png",
					contentType: "image/png",
				}),
			);
			await new Promise((resolve) => setTimeout(resolve, 20));
		} finally {
			process.off("unhandledRejection", onError);
		}
		expect(errors).toEqual([]);
		expect(commits).toEqual(["![shot.png](/api/attachments/att-1)"]);
	});
});

describe("RichTextEditor without uploads", () => {
	afterEach(cleanup);

	test("offers no image picker when the viewer can't upload", () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<RichTextEditor
					value=""
					issueId="issue-1"
					canUpload={false}
					aria-label="Add a comment"
				/>
			</QueryClientProvider>,
		);
		expect(screen.getByRole("textbox")).toBeTruthy();
		expect(
			screen.queryByLabelText("Upload images", { selector: "input" }),
		).toBeNull();
	});
});
