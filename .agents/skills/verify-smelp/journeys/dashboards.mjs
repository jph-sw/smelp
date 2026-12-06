// Feature: features/dashboards.md (`dash-create`, `dash-gadget-add`,
// `dash-arrange`, `dash-persist`, `dash-phone`, `dash-count`, `dash-breakdown`,
// `dash-table`).
// Creates a dashboard from the sidebar, adds two Work items gadgets with
// different queries, moves and resizes them, reloads to see the same layout
// with current results, and checks the single column at phone width. Then adds
// a count of open bugs, a donut of open items by assignee and a two-way table,
// clicks a donut segment through to the matching search, and looks at the
// charts in dark mode.
const stamp = Date.now();
const alpha = `Alpha${stamp}`;
const beta = `Beta${stamp}`;

export default async ({ page, seed, step, shot, aria, expect }) => {
	const rpc = async (procedure, json) => {
		const res = await page.request.post(`/rpc/${procedure}`, { data: { json } });
		if (res.status() !== 200) throw new Error(`${procedure}: ${res.status()} ${await res.text()}`);
		return (await res.json()).json;
	};
	const [state] = await rpc("states/find", { projectId: seed.projectId });
	const createItem = (title) =>
		rpc("issue/create", {
			title,
			description: "",
			state: state.id,
			workspaceId: seed.workspaceId,
			projectId: seed.projectId,
		});

	step("Setup: one alpha and two beta work items, through the API");
	await createItem(`${alpha} first`);
	await createItem(`${beta} one`);
	await createItem(`${beta} two`);

	step("Open Dashboards from the sidebar and create one");
	await page.goto(`/${seed.workspaceId}`);
	await page.getByRole("link", { name: "Dashboards" }).click();
	await page.getByRole("heading", { name: "Dashboards" }).waitFor();
	await page.getByRole("button", { name: "New dashboard" }).click();
	await page.getByRole("dialog").getByRole("textbox", { name: "Name" }).fill(`Week ${stamp}`);
	await page.getByRole("button", { name: "Create dashboard" }).click();
	await page.getByRole("heading", { name: `Week ${stamp}` }).waitFor();
	await shot("empty-dashboard");

	const addGadget = async (title, query) => {
		await page.getByRole("button", { name: "Add gadget" }).first().click();
		const dialog = page.getByRole("dialog", { name: "Add gadget" });
		await dialog.waitFor();
		await dialog.getByRole("textbox", { name: "Title" }).fill(title);
		await dialog.getByRole("textbox", { name: "Search query" }).fill(query);
		await dialog.getByRole("button", { name: "Add gadget" }).click();
		await dialog.waitFor({ state: "hidden" });
	};
	step(`Add gadget "Alphas" (${alpha}) and "Betas" (${beta})`);
	await addGadget("Alphas", alpha);
	await shot("add-dialog-closed");
	await addGadget("Betas", beta);
	const gadgets = page.getByRole("list", { name: "Gadgets" });
	const titles = async () =>
		gadgets.getByRole("listitem").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
	await gadgets.getByRole("link", { name: `${beta} two` }).waitFor();
	await gadgets.getByRole("link", { name: `${alpha} first` }).waitFor();
	expect(JSON.stringify(await titles()) === '["Alphas","Betas"]', "gadgets show in the order added");
	await shot("two-gadgets");

	step("Move Betas earlier and make Alphas wider and taller");
	await page.getByRole("button", { name: "Move Betas earlier" }).click();
	await page.waitForFunction(() => document.querySelector('[aria-label="Gadgets"] li')?.getAttribute("aria-label") === "Betas");
	await page.getByRole("button", { name: "More for Alphas" }).click();
	await page.getByRole("menuitem", { name: "Wider" }).click();
	await page.getByRole("button", { name: "More for Alphas" }).click();
	await page.getByRole("menuitem", { name: "Taller" }).click();
	await page.waitForFunction(() => document.querySelector('[aria-label="Alphas"]')?.getAttribute("data-height") === "3");
	await shot("rearranged-editing");
	await page.getByRole("button", { name: "Done" }).click();
	await page.getByRole("button", { name: "Edit", exact: true }).waitFor();
	await aria("rearranged", page.getByRole("main"));

	step("Setup: a second alpha item appears after the layout was saved");
	await createItem(`${alpha} second`);

	step("Reload: same layout, current results");
	await page.reload();
	await gadgets.waitFor();
	expect(JSON.stringify(await titles()) === '["Betas","Alphas"]', "order survived the reload");
	const alphas = gadgets.getByRole("listitem", { name: "Alphas" });
	expect(
		(await alphas.getAttribute("data-width")) === "3" && (await alphas.getAttribute("data-height")) === "3",
		"Alphas kept width 3 and height 3",
	);
	await alphas.getByRole("link", { name: `${alpha} second` }).waitFor();
	expect(await alphas.getByRole("link", { name: `${alpha} first` }).isVisible(), "Alphas lists both alpha items, the new one included");
	expect(
		!(await gadgets.getByRole("listitem", { name: "Betas" }).getByRole("link", { name: new RegExp(alpha) }).count()),
		"Betas runs its own query",
	);
	const betasBox = await gadgets.getByRole("listitem", { name: "Betas" }).boundingBox();
	const alphasBox = await alphas.boundingBox();
	expect(alphasBox.width > betasBox.width * 1.3, `Alphas is wider (${Math.round(alphasBox.width)} vs ${Math.round(betasBox.width)}px)`);
	await shot("after-reload");

	step("Check the stored layout through the API");
	const [found] = (await rpc("dashboards/find", { workspaceId: seed.workspaceId })).filter((d) => d.name === `Week ${stamp}`);
	const stored = await rpc("dashboards/get", { id: found.id });
	expect(
		JSON.stringify(stored.gadgets.map((g) => [g.title, g.position, g.width, g.height])) === '[["Betas",0,2,2],["Alphas",1,3,3]]',
		"dashboards/get returns Betas then Alphas with their sizes",
	);

	step("Phone width: one column, 16px gutter, no horizontal scroll");
	await page.setViewportSize({ width: 375, height: 812 });
	await page.reload();
	await alphas.getByRole("link", { name: `${alpha} second` }).waitFor();
	// Measured from the app shell's scrolling pane, which every page sits in.
	const phone = await page.evaluate(() => {
		const grid = document.querySelector('[aria-label="Gadgets"]');
		let pane = grid.parentElement;
		while (pane && getComputedStyle(pane).overflowY !== "auto") pane = pane.parentElement;
		const box = pane.getBoundingClientRect();
		const border = Number.parseFloat(getComputedStyle(pane).borderLeftWidth);
		const items = [...grid.children].map((li) => li.getBoundingClientRect());
		return {
			scrollWidth: document.documentElement.scrollWidth,
			innerWidth: window.innerWidth,
			paneScrolls: pane.scrollWidth > pane.clientWidth,
			lefts: items.map((r) => Math.round(r.left - box.left - border)),
			rights: items.map((r) => Math.round(box.right - border - r.right)),
			tops: items.map((r) => Math.round(r.top)),
		};
	});
	expect(
		phone.scrollWidth <= phone.innerWidth && !phone.paneScrolls,
		`no horizontal scroll (${phone.scrollWidth} <= ${phone.innerWidth}, pane scrolls: ${phone.paneScrolls})`,
	);
	expect(new Set(phone.lefts).size === 1 && phone.tops[1] > phone.tops[0], `gadgets stack in one column (lefts ${phone.lefts}, tops ${phone.tops})`);
	expect(phone.lefts.every((x) => x === 16) && phone.rights.every((x) => x === 16), `16px gutters (left ${phone.lefts}, right ${phone.rights})`);
	await shot("phone");
	await aria("phone", page.getByRole("main"));

	step("Chart gadgets: setup, open bugs (two for vera, one unassigned) and a closed one");
	await page.setViewportSize({ width: 1280, height: 900 });
	const veraId = (await rpc("auth/me", {})).user.id;
	const done = (await rpc("states/find", { projectId: seed.projectId })).find((s) => s.name === "Done");
	const bug = (title, extra = {}) =>
		rpc("issue/create", {
			title,
			description: "",
			state: state.id,
			workspaceId: seed.workspaceId,
			projectId: seed.projectId,
			type: "bug",
			assignee: null,
			...extra,
		});
	const before = (await rpc("issues/count", { workspaceId: seed.workspaceId, query: "type:bug is:open" })).total;
	await bug(`Bug ${stamp} a`, { assignee: veraId });
	await bug(`Bug ${stamp} b`, { assignee: veraId });
	await bug(`Bug ${stamp} c`);
	await bug(`Bug ${stamp} closed`, { state: done.id, assignee: veraId });

	const addChart = async (type, title, query, choices = {}) => {
		await page.getByRole("button", { name: "Add gadget" }).first().click();
		const dialog = page.getByRole("dialog", { name: "Add gadget" });
		await dialog.waitFor();
		await dialog.getByRole("combobox", { name: "Type" }).click();
		await page.getByRole("option", { name: type, exact: true }).click();
		await dialog.getByRole("textbox", { name: "Title" }).fill(title);
		await dialog.getByRole("textbox", { name: "Search query" }).fill(query);
		for (const [box, option] of Object.entries(choices)) {
			await dialog.getByRole("combobox", { name: box, exact: true }).click();
			await page.getByRole("option", { name: option, exact: true }).click();
		}
		await shot(`add-${type.toLowerCase().replace(/\W+/g, "-")}`);
		await dialog.getByRole("button", { name: "Add gadget" }).click();
		await dialog.waitFor({ state: "hidden" });
	};
	step("Add Count, Breakdown (donut by assignee) and Two-way table gadgets in the Add gadget dialog");
	await page.reload();
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	await addChart("Count", "Open bugs", "type:bug is:open");
	await addChart("Breakdown", "Open by assignee", "is:open", { "Group by": "Assignee", Chart: "Donut" });
	await addChart("Two-way table", "Assignee by type", "is:open", { Rows: "Assignee", Columns: "Type" });
	await page.getByRole("button", { name: "Done" }).click();
	await page.getByRole("button", { name: "Edit", exact: true }).waitFor();

	step("The count shows the open bugs, all of them counted by the API");
	const expected = await rpc("issues/count", { workspaceId: seed.workspaceId, query: "type:bug is:open" });
	const count = gadgets.getByRole("listitem", { name: "Open bugs" });
	await count.getByText(String(expected.total), { exact: true }).first().waitFor();
	expect(expected.total === before + 3, `issues/count says ${before} + 3 open bugs (${expected.total})`);
	expect((await count.textContent()).includes(`${expected.total} created since`), "the count compares with bugs created in the last 7 days");

	step("The donut's legend matches the API's counts by assignee");
	const byAssignee = await rpc("issues/count", { workspaceId: seed.workspaceId, query: "is:open", groupBy: ["assignee"] });
	const donut = gadgets.getByRole("listitem", { name: "Open by assignee" });
	const legend = donut.getByRole("list", { name: "Work items by assignee" });
	await legend.waitFor();
	const legendText = await legend.getByRole("listitem").allTextContents();
	const want = byAssignee.rows.map((r) => `${r.values[0].label}${r.count}`);
	expect(
		JSON.stringify(legendText.map((t) => t.replace(/ · \d+%$/, ""))) === JSON.stringify(want),
		`legend ${JSON.stringify(legendText)} matches ${JSON.stringify(want)}`,
	);
	await aria("charts", page.getByRole("main"));
	await donut.scrollIntoViewIfNeeded();
	await shot("charts-light");

	const table = gadgets.getByRole("listitem", { name: "Assignee by type" });
	await table.getByRole("table").waitFor();
	const cells = await rpc("issues/count", { workspaceId: seed.workspaceId, query: "is:open", groupBy: ["assignee", "type"] });
	const veraBugs = cells.rows.find((r) => r.values[0].label === "vera" && r.values[1].key === "bug").count;
	expect(
		await table.getByRole("link", { name: `vera, Bug: ${veraBugs} work items, open in search` }).isVisible(),
		`the table links vera's ${veraBugs} open bugs, as issues/count has them`,
	);

	step("Click vera's segment of the donut itself: the search opens narrowed to vera");
	const veraIndex = byAssignee.rows.findIndex((r) => r.values[0].label === "vera");
	await donut.locator("svg").scrollIntoViewIfNeeded();
	const point = await donut.locator("svg circle").nth(veraIndex).evaluate((circle) => {
		const svg = circle.ownerSVGElement;
		const box = svg.getBoundingClientRect();
		const r = Number(circle.getAttribute("r"));
		const [dash] = circle.getAttribute("stroke-dasharray").split(" ").map(Number);
		const start = -Number(circle.getAttribute("stroke-dashoffset"));
		// The ring starts at the top and runs clockwise; aim at the segment's middle.
		const angle = ((start + dash / 2) / (2 * Math.PI * r)) * 2 * Math.PI;
		const scale = box.width / svg.viewBox.baseVal.width;
		const cx = box.left + box.width / 2;
		const cy = box.top + box.height / 2;
		return { x: cx + Math.sin(angle) * r * scale, y: cy - Math.cos(angle) * r * scale };
	});
	await page.mouse.click(point.x, point.y);
	await page.waitForURL(/\/search\?/);
	const url = new URL(page.url());
	expect(url.searchParams.get("q") === 'is:open assignee:"vera"', `search query is ${url.searchParams.get("q")}`);
	const veraOpen = byAssignee.rows[veraIndex].count;
	await page.getByRole("link", { name: `Bug ${stamp} a` }).waitFor();
	await page.getByRole("link", { name: `Bug ${stamp} b` }).waitFor();
	expect(await page.getByRole("link", { name: `Bug ${stamp} closed` }).count() === 0, "the closed bug isn't in the drilled search");
	expect(await page.getByRole("link", { name: `Bug ${stamp} c` }).count() === 0, "the unassigned bug isn't in it either");
	await shot("drilled-search");
	step(`(vera has ${veraOpen} open items by the API)`);

	step("Dark mode: same charts, series colours from the dark tokens");
	await page.goBack();
	await legend.waitFor();
	const lightStroke = await donut.locator("svg circle").first().evaluate((c) => getComputedStyle(c).stroke);
	await page.emulateMedia({ colorScheme: "dark" });
	await page.reload();
	await legend.waitFor();
	expect(await page.evaluate(() => document.documentElement.classList.contains("dark")), "the page is in dark mode");
	const dark = await donut.evaluate((el) => {
		const circle = el.querySelector("svg circle");
		const text = el.querySelector("ul span.truncate");
		return { stroke: getComputedStyle(circle).stroke, text: getComputedStyle(text).color, bg: getComputedStyle(document.body).backgroundColor };
	});
	expect(dark.stroke !== lightStroke, `segment colour changes for dark (${lightStroke} → ${dark.stroke})`);
	step(`dark legend text ${dark.text} on ${dark.bg}`);
	await donut.scrollIntoViewIfNeeded();
	await shot("charts-dark");
	await page.emulateMedia({ colorScheme: "light" });
};
