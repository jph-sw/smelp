import { afterEach, describe, expect, test } from "bun:test";
import { AlertDialog, AlertDialogTrigger } from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import { Popover, PopoverTrigger } from "#/components/ui/popover";
import { cleanup, render, screen } from "#/test/dom";

describe("Button", () => {
	afterEach(cleanup);

	test("marks a plain button with its variant and size", () => {
		render(
			<Button variant="secondary" size="xs">
				Join
			</Button>,
		);
		const button = screen.getByRole("button", { name: "Join" });
		expect(button.dataset.slot).toBe("button");
		expect(button.dataset.variant).toBe("secondary");
		expect(button.dataset.size).toBe("xs");
	});

	test("a trigger rendered as a Button keeps its own slot", () => {
		render(
			<>
				<AlertDialog>
					<AlertDialogTrigger render={<Button variant="ghost" size="xs" />}>
						Delete
					</AlertDialogTrigger>
				</AlertDialog>
				<Popover>
					<PopoverTrigger
						render={<Button variant="ghost" size="icon-xs" />}
						aria-label="Options"
					/>
				</Popover>
			</>,
		);
		const remove = screen.getByRole("button", { name: "Delete" });
		expect(remove.dataset.slot).toBe("alert-dialog-trigger");
		expect(remove.dataset.variant).toBe("ghost");
		expect(remove.dataset.size).toBe("xs");
		const options = screen.getByRole("button", { name: "Options" });
		expect(options.dataset.slot).toBe("popover-trigger");
		expect(options.dataset.size).toBe("icon-xs");
	});
});
