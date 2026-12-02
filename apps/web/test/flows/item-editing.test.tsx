import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { toast } from "#/components/ui/toast";
import { RpcError, type RpcHandler, renderApp } from "#/test/app";
import { cleanup, screen, waitFor } from "#/test/dom";
import { type FakeIssue, workItem, workspaceApi } from "./workspace-api";

let server: { items: FakeIssue[] };
let api: ReturnType<typeof workspaceApi>;

const serve = (overrides: Record<string, RpcHandler> = {}) => {
	api = workspaceApi(server, overrides);
};

beforeEach(() => {
	server = { items: [workItem("WEB-1", { title: "Fix login" })] };
});

afterEach(() => {
	cleanup();
	toast.dismiss();
	api.restore();
});

async function openItem() {
	const app = await renderApp("/team/browse/WEB-1");
	await screen.findByRole("textbox", { name: "Title" });
	return app;
}
const title = () =>
	screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Title" });
const heading = () => screen.getByRole("heading", { level: 1 });

describe("editing a work item", () => {
	test("a new title saves when you press Enter", async () => {
		serve();
		const { user } = await openItem();
		await user.clear(title());
		await user.type(title(), "Fix sign-in on Safari{Enter}");

		await waitFor(() =>
			expect(api.inputsTo("issue/update")).toEqual([
				{ id: "WEB-1", title: "Fix sign-in on Safari" },
			]),
		);
		expect(title().value).toBe("Fix sign-in on Safari");
	});

	test("Escape throws the title edit away", async () => {
		serve();
		const { user } = await openItem();
		await user.type(title(), " and more");
		await user.keyboard("{Escape}");

		expect(title().value).toBe("Fix login");
		expect(api.inputsTo("issue/update")).toEqual([]);
	});

	test("an emptied title is put back instead of saved", async () => {
		serve();
		const { user } = await openItem();
		await user.clear(title());
		await user.tab();

		expect(title().value).toBe("Fix login");
		expect(api.inputsTo("issue/update")).toEqual([]);
	});

	test("choosing a state saves it", async () => {
		serve();
		const { user } = await openItem();
		// The properties render twice, beside the page and under it on narrow
		// screens, and CSS shows one.
		const [stateSelect] = screen.getAllByRole("combobox", { name: "State" });
		await user.click(stateSelect);
		await user.click(await screen.findByRole("option", { name: "Done" }));

		await waitFor(() =>
			expect(api.inputsTo("issue/update")).toEqual([
				{ id: "WEB-1", state: "done" },
			]),
		);
		expect(stateSelect.textContent).toContain("Done");
	});

	test("a description saves when you leave it", async () => {
		serve();
		const { user } = await openItem();
		const editor = screen.getByRole("textbox", { name: "Description" });
		// On the paragraph: Happy DOM puts a click on the editor itself before
		// it, where typing starts a new paragraph.
		await user.click(editor.querySelector("p") ?? editor);
		await user.keyboard("Steps to reproduce");
		await user.click(heading());

		await waitFor(() =>
			expect(api.inputsTo("issue/update")).toEqual([
				{ id: "WEB-1", description: "Steps to reproduce" },
			]),
		);
	});

	test("a save the server refuses puts the old title back and says so", async () => {
		serve({
			// A reply in the same tick leaves the rejected title in the field:
			// SMELP-186.
			"issue/update": async () => {
				await new Promise((r) => setTimeout(r, 50));
				return new RpcError(403, "FORBIDDEN", "Not allowed");
			},
		});
		const { user } = await openItem();
		await user.clear(title());
		await user.type(title(), "Renamed{Enter}");

		expect(await screen.findByText("Not allowed")).toBeTruthy();
		await waitFor(() => expect(title().value).toBe("Fix login"));
	});
});
