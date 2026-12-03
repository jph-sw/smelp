// Feature: features/work-items.md (`board-group`).
// SMELP-203: the board grouped by assignee shows a lane per assignee plus
// Unassigned, dragging a card into another lane changes its assignee, the list
// shows a section per group, and the card menu still moves a card's state.
const run = Date.now();

export default async ({ page, seed, step, shot, aria, expect }) => {
	const rpc = async (path, json) => {
		const res = await page.request.post(`/rpc/${path}`, { data: { json } });
		const body = await res.json();
		if (!res.ok()) throw new Error(`${path}: ${res.status()} ${JSON.stringify(body)}`);
		return body.json;
	};
	const me = (await rpc("projectMembers/find", { projectId: seed.projectId })).find(
		(member) => member.displayName === "vera",
	);
	const states = await rpc("states/find", { projectId: seed.projectId });
	const todo = states.find((s) => s.name === "Todo");
	const title = `Lane mover ${run}`;

	step("Seed one item assigned to vera and one unassigned, both in Todo");
	await rpc("issue/create", {
		title: `Vera's item ${run}`,
		description: "",
		state: todo.id,
		assignee: me.userId,
		workspaceId: seed.workspaceId,
		projectId: seed.projectId,
	});
	const mover = await rpc("issue/create", {
		title,
		description: "",
		state: todo.id,
		assignee: null,
		workspaceId: seed.workspaceId,
		projectId: seed.projectId,
	});

	step("Open the board and group it by assignee");
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}`);
	await page.getByRole("heading", { name: seed.projectName }).waitFor();
	await page.getByRole("combobox", { name: "Group by" }).click();
	await page.getByRole("option", { name: "Group by assignee" }).click();
	await page.waitForURL(/group=assignee/);
	const veraLane = page.getByRole("region", { name: "vera" });
	const unassignedLane = page.getByRole("region", { name: "Unassigned" });
	await veraLane.waitFor();
	const lanes = await page.locator("main section[aria-label]").evaluateAll((els) =>
		els.map((el) => el.getAttribute("aria-label")),
	);
	expect(JSON.stringify(lanes) === JSON.stringify(["vera", "Unassigned"]), `lanes are vera, Unassigned (got ${JSON.stringify(lanes)})`);
	const card = (lane) => lane.getByRole("button", { name: new RegExp(title) });
	expect((await card(unassignedLane).count()) === 1, "the unassigned card is in the Unassigned lane");
	await shot("grouped-before");
	await aria("grouped-before", page.getByRole("main"));

	step("Drag the card from Unassigned into vera's Todo column");
	const from = await card(unassignedLane).boundingBox();
	const target = veraLane.locator(`[id$=":${todo.id}"]`).first();
	const to = await target.boundingBox();
	const saved = page.waitForResponse((r) => r.url().includes("/rpc/issue/update"));
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(from.x + from.width / 2 + 5, from.y + from.height / 2 + 5, { steps: 5 });
	await page.mouse.move(to.x + to.width / 2, to.y + to.height - 10, { steps: 20 });
	await page.waitForTimeout(200);
	await page.mouse.up();
	await saved;
	await page.waitForTimeout(500);
	expect((await card(veraLane).count()) === 1, "the card now shows in vera's lane");
	await shot("grouped-after-drag");

	const stored = await rpc("issue/find", { issueId: mover.id });
	expect(stored.assignee === me.userId, "the stored item is assigned to vera");
	expect(stored.state === todo.id, "the stored item stayed in Todo");

	step("Reload: the grouping stays and the card stays in vera's lane");
	await page.reload();
	await veraLane.waitFor();
	expect((await card(veraLane).count()) === 1, "the card is in vera's lane after reload");

	step("Move the card's state from its menu, keyboard-style, inside its lane");
	await page.getByRole("button", { name: `Move ${mover.id} to another state` }).focus();
	await page.keyboard.press("Enter");
	const moved = page.waitForResponse((r) => r.url().includes("/rpc/issue/update"));
	await page.getByRole("menuitemradio", { name: "In Progress" }).click();
	await moved;
	const afterMenu = await rpc("issue/find", { issueId: mover.id });
	const inProgress = states.find((s) => s.name === "In Progress");
	expect(afterMenu.state === inProgress.id && afterMenu.assignee === me.userId, "the menu changed the state and kept the assignee");

	step("Collapse vera's lane");
	await page.getByRole("button", { name: "Collapse vera" }).click();
	await card(veraLane).waitFor({ state: "detached" });
	expect((await card(veraLane).count()) === 0, "a collapsed lane hides its cards");
	await shot("lane-collapsed");
	await page.getByRole("button", { name: "Expand vera" }).click();

	step("The list view shows a section per assignee with its count");
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}?view=list&group=assignee`);
	const table = page.getByRole("table", { name: "Work items" });
	await table.waitFor();
	const rows = await table.getByRole("row").allInnerTexts();
	const headers = rows.map((r) => r.replace(/\s+/g, " ").trim()).filter((r) => /^(V )?(vera|Unassigned) \d+$/.test(r));
	expect(headers.length === 2, `two section headers (got ${JSON.stringify(headers)})`);
	await shot("list-sections");
	await aria("list-sections", table);
};
