import { describe, expect, mock, test } from "bun:test";
import type { ProjectMember } from "@smelp/db";
import type { Role } from "#/components/settings/role-select";
import { act, render, screen, setupDom, userEvent, within } from "#/test/dom";
import { canManageMembers, createColumns } from "./columns";
import { DataTable } from "./data-table";

setupDom();

const member = (id: string, fullName: string) =>
	({
		id,
		userId: `user-${id}`,
		fullName,
		displayName: fullName.split(" ")[0],
		email: `${id}@example.com`,
		role: "member",
		image: null,
		createdAt: new Date("2026-01-01"),
	}) as unknown as ProjectMember;

const ana = member("ana", "Ana Lopez");
const ben = member("ben", "Ben Okafor");

function renderMembers({
	canManage,
	onRemove = async () => {},
	onRoleChange = () => {},
}: {
	canManage: boolean;
	onRemove?: (member: ProjectMember) => Promise<void>;
	onRoleChange?: (member: ProjectMember, role: Role) => void;
}) {
	render(
		<DataTable
			columns={createColumns({ canManage, onRemove, onRoleChange })}
			data={[ana, ben]}
		/>,
	);
	return userEvent.setup();
}

const removeButtons = () =>
	screen.queryAllByRole("button", { name: "Remove member" });

async function openRemoveDialog(
	user: ReturnType<typeof userEvent.setup>,
	row: number,
) {
	await user.click(removeButtons()[row]);
	return within(screen.getByRole("alertdialog"));
}

describe("canManageMembers", () => {
	const cases = [
		{ instanceRole: "admin", projectRole: undefined, expected: true },
		{ instanceRole: null, projectRole: "admin", expected: true },
		{ instanceRole: null, projectRole: "member", expected: false },
		{ instanceRole: null, projectRole: "guest", expected: false },
		{ instanceRole: "user", projectRole: undefined, expected: false },
		{ instanceRole: undefined, projectRole: undefined, expected: false },
	] as const;

	for (const { instanceRole, projectRole, expected } of cases) {
		test(`instance ${instanceRole}, project ${projectRole}: ${expected}`, () => {
			expect(
				canManageMembers({ isArchived: false, instanceRole, projectRole }),
			).toBe(expected);
		});
	}

	test("nobody manages the members of an archived project", () => {
		expect(
			canManageMembers({
				isArchived: true,
				instanceRole: "admin",
				projectRole: "admin",
			}),
		).toBe(false);
	});
});

describe("members table", () => {
	test("shows every member with their avatar, past the tenth", () => {
		const twelve = Array.from({ length: 12 }, (_, i) => ({
			...member(`m${i + 1}`, `Member ${i + 1}`),
			image: `https://avatars.example.com/m${i + 1}.png`,
		}));
		const { container } = render(
			<DataTable
				columns={createColumns({
					canManage: false,
					onRemove: async () => {},
					onRoleChange: () => {},
				})}
				data={twelve}
			/>,
		);
		expect(screen.getAllByRole("row")).toHaveLength(13);
		expect(screen.getByText("Member 12")).toBeTruthy();
		expect(
			[...container.querySelectorAll("img")].map((img) =>
				img.getAttribute("src"),
			),
		).toEqual(twelve.map((m) => m.image));
	});

	test("shows a remove action on every row for someone who can manage", () => {
		renderMembers({ canManage: true });
		expect(removeButtons()).toHaveLength(2);
	});

	test("hides the remove action from everyone else", () => {
		renderMembers({ canManage: false });
		expect(screen.getAllByRole("row")).toHaveLength(3);
		expect(removeButtons()).toHaveLength(0);
		expect(
			screen.getAllByRole("columnheader").map((h) => h.textContent),
		).toEqual(["Full name", "Display name", "Email", "Role", "Joining date"]);
	});

	test("gives someone who can manage a role picker per member", async () => {
		const onRoleChange = mock((_: ProjectMember, __: Role) => {});
		const user = renderMembers({ canManage: true, onRoleChange });
		await user.click(screen.getByRole("combobox", { name: "Role for Ben" }));
		await user.click(screen.getByRole("option", { name: "Admin" }));
		expect(onRoleChange).toHaveBeenCalledTimes(1);
		expect(onRoleChange.mock.calls[0]).toEqual([ben, "admin"]);
	});

	test("shows everyone else the role as text", () => {
		renderMembers({ canManage: false });
		expect(screen.queryAllByRole("combobox")).toHaveLength(0);
		expect(screen.getAllByText("member")).toHaveLength(2);
	});

	test("asks before removing, naming the member", async () => {
		const user = renderMembers({ canManage: true });
		const dialog = await openRemoveDialog(user, 1);
		expect(dialog.getByRole("heading").textContent).toBe("Remove Ben Okafor?");
	});

	test("Cancel keeps the member", async () => {
		const onRemove = mock(async () => {});
		const user = renderMembers({ canManage: true, onRemove });
		const dialog = await openRemoveDialog(user, 1);
		await user.click(dialog.getByRole("button", { name: "Cancel" }));
		expect(onRemove).not.toHaveBeenCalled();
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	test("Remove member removes that row's member", async () => {
		const onRemove = mock(async (_: ProjectMember) => {});
		const user = renderMembers({ canManage: true, onRemove });
		const dialog = await openRemoveDialog(user, 1);
		await user.click(dialog.getByRole("button", { name: "Remove member" }));
		expect(onRemove).toHaveBeenCalledTimes(1);
		expect(onRemove.mock.calls[0][0]).toBe(ben);
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	test("keeps the dialog open while the removal runs", async () => {
		let finish = () => {};
		const onRemove = () =>
			new Promise<void>((resolve) => {
				finish = resolve;
			});
		const user = renderMembers({ canManage: true, onRemove });
		const dialog = await openRemoveDialog(user, 0);
		const confirm = dialog.getByRole("button", { name: "Remove member" });
		await user.click(confirm);
		try {
			expect(screen.queryByRole("alertdialog")).not.toBeNull();
			expect(confirm.getAttribute("aria-busy")).toBe("true");
			await user.click(dialog.getByRole("button", { name: "Cancel" }));
			expect(screen.queryByRole("alertdialog")).not.toBeNull();
		} finally {
			await act(async () => finish());
		}
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});
});
