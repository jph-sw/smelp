import { afterEach, describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import { act, cleanup, render, screen, userEvent } from "#/test/dom";
import { richTextExtensions } from "./extensions";
import { askForLink, createSlashMenuStore, SlashMenu } from "./slash-menu";

let editor: Editor | undefined;

afterEach(() => {
	cleanup();
	editor?.destroy();
	editor = undefined;
});

// "Read the docs" with "docs" (positions 10 to 14) selected, and the link field
// opened over it.
function openLinkField() {
	const element = document.createElement("div");
	document.body.append(element);
	editor = new Editor({
		element,
		extensions: richTextExtensions(),
		content: "<p>Read the docs</p>",
	});
	editor.view.coordsAtPos = () => ({ left: 0, right: 0, top: 0, bottom: 10 });
	editor.commands.setTextSelection({ from: 10, to: 14 });
	const store = createSlashMenuStore();
	render(<SlashMenu editor={editor} store={store} />);
	act(() => askForLink(editor as Editor, store));
	return { editor, store };
}

describe("Link field", () => {
	test("keeps the selected text while it is open", () => {
		const { editor } = openLinkField();
		expect(editor.getText()).toBe("Read the docs");
	});

	test("Escape leaves the text and the selection as they were", async () => {
		const { editor, store } = openLinkField();
		await userEvent.type(screen.getByLabelText("Link address"), "{Escape}");
		expect(store.getState().mode).toBe("closed");
		expect(editor.getHTML()).toBe("<p>Read the docs</p>");
		expect(editor.state.selection.from).toBe(10);
		expect(editor.state.selection.to).toBe(14);
	});

	test("an empty Enter leaves the text unchanged", async () => {
		const { editor, store } = openLinkField();
		await userEvent.type(screen.getByLabelText("Link address"), "{Enter}");
		expect(store.getState().mode).toBe("closed");
		expect(editor.getHTML()).toBe("<p>Read the docs</p>");
	});

	test("leaving the field leaves the text unchanged", async () => {
		const { editor, store } = openLinkField();
		act(() => screen.getByLabelText("Link address").blur());
		expect(store.getState().mode).toBe("closed");
		expect(editor.getHTML()).toBe("<p>Read the docs</p>");
	});

	test("confirming an address links the selected text", async () => {
		const { editor, store } = openLinkField();
		await userEvent.type(
			screen.getByLabelText("Link address"),
			"https://example.com{Enter}",
		);
		expect(store.getState().mode).toBe("closed");
		expect(editor.getText()).toBe("Read the docs");
		const link = editor.view.dom.querySelector("a");
		expect(link?.textContent).toBe("docs");
		expect(link?.getAttribute("href")).toBe("https://example.com");
	});

	test("an unsafe address shows an error and changes nothing", async () => {
		const { editor, store } = openLinkField();
		const field = screen.getByLabelText("Link address");
		await userEvent.type(field, "javascript:alert(1){Enter}");
		expect(store.getState().mode).toBe("link");
		expect(field.getAttribute("aria-invalid")).toBe("true");
		const error = screen.getByText("Enter a web or email address.");
		expect(field.getAttribute("aria-describedby")).toBe(error.id);
		expect(editor.getHTML()).toBe("<p>Read the docs</p>");
	});
});
