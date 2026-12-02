import { afterEach, describe, expect, test } from "bun:test";
import { BreadcrumbLink } from "#/components/ui/breadcrumb";
import { Button } from "#/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#/components/ui/collapsible";
import { SidebarMenuButton } from "#/components/ui/sidebar";
import { Spinner } from "#/components/ui/spinner";
import { cleanup, render, screen, userEvent } from "#/test/dom";

afterEach(cleanup);

function RouterLink(props: React.ComponentProps<"a">) {
	return <a data-router-link="" {...props} />;
}

describe("Spinner", () => {
	test("a busy button keeps its own name", () => {
		render(
			<Button disabled>
				<Spinner />
				Check again
			</Button>,
		);
		expect(screen.getByRole("button").textContent).toBe("Check again");
		expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
		expect(screen.queryByRole("status")).toBeNull();
	});

	test("stops spinning when motion is reduced", () => {
		const { container } = render(<Spinner />);
		const spinner = container.querySelector("[data-slot=spinner]");
		expect(spinner?.getAttribute("class")).toContain(
			"motion-reduce:animate-none",
		);
	});
});

describe("render props", () => {
	test("BreadcrumbLink passes its props and classes to the rendered element", () => {
		render(
			<BreadcrumbLink
				href="/projects"
				className="font-medium"
				render={<RouterLink className="underline" />}
			>
				Projects
			</BreadcrumbLink>,
		);
		const link = screen.getByRole("link", { name: "Projects" });
		expect(link.getAttribute("href")).toBe("/projects");
		expect(link.dataset.routerLink).toBe("");
		expect(link.className).toContain("hover:text-foreground");
		expect(link.className).toContain("font-medium");
		expect(link.className).toContain("underline");
	});

	test("SidebarMenuButton renders a button, or the element it's given", () => {
		render(
			<>
				<SidebarMenuButton>Inbox</SidebarMenuButton>
				<SidebarMenuButton isActive render={<a href="/board" />}>
					Board
				</SidebarMenuButton>
			</>,
		);
		const button = screen.getByRole("button", { name: "Inbox" });
		expect(button.getAttribute("type")).toBe("button");
		expect(button.dataset.active).toBeUndefined();

		const link = screen.getByRole("link", { name: "Board" });
		expect(link.hasAttribute("type")).toBe(false);
		expect(link.hasAttribute("data-active")).toBe(true);
		expect(link.className).toContain("rounded-md");
	});

	test("a Collapsible trigger rendered as a Button toggles its panel", async () => {
		const user = userEvent.setup();
		render(
			<Collapsible defaultOpen>
				<CollapsibleTrigger
					render={<Button variant="ghost" size="icon-sm" />}
					aria-label="Show projects"
				/>
				<CollapsibleContent>Website</CollapsibleContent>
			</Collapsible>,
		);
		const trigger = screen.getByRole("button", { name: "Show projects" });
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		expect(screen.queryByText("Website")).toBeTruthy();

		await user.click(trigger);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		expect(screen.getByRole("button", { name: "Show projects" })).toBe(trigger);
	});
});
