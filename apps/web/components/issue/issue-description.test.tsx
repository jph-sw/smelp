import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, userEvent, waitFor } from "#/test/dom";
import { IssueDescription } from "./issue-description";

// Loaded after the DOM exists, because the API client reads the window's origin.
const { attachmentLimitsQueryOptions } = await import("#/lib/data/issue");

const conflict = (theirs: string) =>
	new ORPCError("CONFLICT", { data: { description: theirs } });

function renderDescription(
	onSave: (value: string, base: string) => Promise<unknown>,
) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { staleTime: Infinity } },
	});
	queryClient.setQueryData(attachmentLimitsQueryOptions.queryKey, {
		maxBytes: 1_000_000,
	});
	const view = (value: string) => (
		<QueryClientProvider client={queryClient}>
			<IssueDescription
				issueId="issue-1"
				value={value}
				canWrite
				mentions={{ members: [], currentUserId: undefined }}
				onSave={onSave}
			/>
		</QueryClientProvider>
	);
	const result = render(view("Original"));
	return { rerender: (value: string) => result.rerender(view(value)) };
}

const editor = () => screen.getByRole("textbox", { name: "Description" });

async function editAndLeave() {
	await userEvent.type(editor(), " mine");
	act(() => editor().blur());
	await screen.findByRole("alert");
}

describe("IssueDescription when someone else saved meanwhile", () => {
	// The editor looks up upload limits and work item links.
	beforeEach(() => {
		spyOn(globalThis, "fetch").mockImplementation((async () =>
			Response.json([])) as unknown as typeof fetch);
	});
	afterEach(() => {
		cleanup();
		(
			globalThis.fetch as unknown as { mockRestore?: () => void }
		).mockRestore?.();
	});

	test("keeps your text, shows theirs, and saves yours over theirs on request", async () => {
		const saves: [string, string][] = [];
		let refuse = true;
		const { rerender } = renderDescription(async (value, base) => {
			saves.push([value, base]);
			if (refuse) throw conflict("Theirs");
		});

		await editAndLeave();
		expect(saves).toEqual([["Original mine", "Original"]]);
		expect(screen.getByRole("alert").textContent).toContain(
			"Someone else changed this description",
		);
		expect(screen.getByLabelText("Their description").textContent).toBe(
			"Theirs",
		);
		// Their text arriving from the server doesn't replace yours.
		rerender("Theirs");
		expect(editor().textContent).toBe("Original mine");

		refuse = false;
		await userEvent.click(screen.getByRole("button", { name: "Save mine" }));
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		expect(saves[1]).toEqual(["Original mine", "Theirs"]);
	});

	test("an edit made while the warning shows isn't saved until you choose", async () => {
		const saves: [string, string][] = [];
		renderDescription(async (value, base) => {
			saves.push([value, base]);
			if (saves.length === 1) throw conflict("Theirs");
		});

		await editAndLeave();
		await userEvent.type(editor(), " more");
		act(() => editor().blur());
		expect(saves).toHaveLength(1);

		await userEvent.click(screen.getByRole("button", { name: "Save mine" }));
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		expect(saves[1]).toEqual(["Original mine more", "Theirs"]);
	});

	test("using theirs puts their text in the editor", async () => {
		const { rerender } = renderDescription(async () => {
			throw conflict("Theirs");
		});

		await editAndLeave();
		rerender("Theirs");
		await userEvent.click(screen.getByRole("button", { name: "Use theirs" }));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(editor().textContent).toBe("Theirs");
	});
});
