import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render, screen, userEvent } from "#/test/dom";
import {
	Sidebar,
	SidebarProvider,
	SidebarTrigger,
	useSidebar,
} from "./sidebar";

const desktopWidth = window.innerWidth;

afterEach(() => {
	cleanup();
	// biome-ignore lint/suspicious/noDocumentCookie: resets the cookie the sidebar reads
	document.cookie = "sidebar_state=; path=/; max-age=0";
	window.innerWidth = desktopWidth;
});

function SidebarState() {
	const { open, openMobile } = useSidebar();
	return (
		<output aria-label="Sidebar state">
			{`${open ? "expanded" : "collapsed"} ${openMobile ? "drawer-open" : "drawer-closed"}`}
		</output>
	);
}

function renderSidebar() {
	return render(
		<SidebarProvider>
			<SidebarTrigger />
			<Sidebar>
				<a href="#projects">Projects</a>
				<button type="button">Not a link</button>
			</Sidebar>
			<SidebarState />
		</SidebarProvider>,
	);
}

const state = () =>
	screen.getByRole("status", { name: "Sidebar state" }).textContent;

describe("Sidebar", () => {
	test("a collapsed sidebar stays collapsed after a reload", async () => {
		const user = userEvent.setup();
		renderSidebar();
		expect(state()).toStartWith("expanded");

		await user.click(screen.getByRole("button", { name: "Toggle sidebar" }));
		expect(state()).toStartWith("collapsed");

		cleanup();
		renderSidebar();
		expect(state()).toStartWith("collapsed");
	});

	test("the mobile drawer closes when a link in it is tapped", async () => {
		window.innerWidth = 400;
		const user = userEvent.setup();
		renderSidebar();
		await act(async () => {});

		await user.click(screen.getByRole("button", { name: "Toggle sidebar" }));
		expect(state()).toEndWith("drawer-open");

		await user.click(await screen.findByRole("button", { name: "Not a link" }));
		expect(state()).toEndWith("drawer-open");

		await user.click(screen.getByRole("link", { name: "Projects" }));
		expect(state()).toEndWith("drawer-closed");
	});
});
