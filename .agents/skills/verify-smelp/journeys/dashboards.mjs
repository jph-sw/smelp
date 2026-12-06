// Feature: features/dashboards.md (`dash-create`, `dash-gadget-add`,
// `dash-arrange`, `dash-persist`, `dash-phone`, `dash-trends`).
// Creates a dashboard from the sidebar, adds two Work items gadgets with
// different queries, moves and resizes them, reloads to see the same layout
// with current results, and checks the single column at phone width. Then adds
// a Created vs completed gadget and a current-cycle gadget and checks both
// against the project's Insights page and the cycle page.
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

	step("Setup: a running cycle in the project with two estimated items, one done, through the API");
	const states = await rpc("states/find", { projectId: seed.projectId });
	const done = states.find((s) => s.name === "Done");
	const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
	const cycle = await rpc("cycles/create", {
		projectId: seed.projectId,
		name: `Sprint ${stamp}`,
		startDate: day(-3),
		endDate: day(4),
	});
	for (const [title, estimate] of [[`Cycle ${stamp} one`, 3], [`Cycle ${stamp} two`, 5]]) {
		const item = await rpc("issue/create", {
			title,
			description: "",
			state: state.id,
			workspaceId: seed.workspaceId,
			projectId: seed.projectId,
			estimate,
			cycleId: cycle.id,
		});
		if (estimate === 3) await rpc("issue/update", { id: item.id, state: done.id });
	}

	step("Add a Created vs completed gadget and a Cycle gadget in the dashboard's edit mode");
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.reload();
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	const addTyped = async (type, choose) => {
		await page.getByRole("button", { name: "Add gadget" }).first().click();
		const dialog = page.getByRole("dialog", { name: "Add gadget" });
		await dialog.waitFor();
		await dialog.getByRole("combobox", { name: "Type" }).click();
		await page.getByRole("option", { name: type, exact: true }).click();
		await dialog.getByRole("combobox", { name: "Project" }).click();
		await page.getByRole("option", { name: seed.projectName }).click();
		await choose?.(dialog);
		await shot(`add-${type.toLowerCase().replaceAll(" ", "-")}`);
		await dialog.getByRole("button", { name: "Add gadget" }).click();
		await dialog.waitFor({ state: "hidden" });
	};
	await addTyped("Created vs completed", async (dialog) => {
		expect((await dialog.getByRole("combobox", { name: "Period" }).textContent()).includes("Last 30 days"), "the period starts at 30 days, per day");
	});
	await addTyped("Cycle", async (dialog) => {
		expect((await dialog.getByRole("combobox", { name: "Cycle" }).textContent()).includes("The current cycle"), "the cycle starts at the current one");
	});
	await page.getByRole("button", { name: "Done" }).click();
	await page.getByRole("button", { name: "Edit", exact: true }).waitFor();

	const flow = gadgets.getByRole("listitem", { name: "Created vs completed" });
	const sprint = gadgets.getByRole("listitem", { name: "Current cycle" });
	await flow.getByRole("link", { name: `${seed.projectName} insights` }).waitFor();
	const burnupImg = sprint.getByRole("img", { name: /^Burn-up:/ });
	await burnupImg.waitFor();
	const caption = await flow.locator("figcaption").innerText();
	const gadgetCreated = Number(caption.match(/Created\s+(\d+)/)[1]);
	const gadgetCompleted = Number(caption.match(/Completed\s+(\d+)/)[1]);
	const gadgetBurnup = await burnupImg.getAttribute("aria-label");
	step(`Gadgets: created ${gadgetCreated}, completed ${gadgetCompleted}; ${gadgetBurnup}`);
	expect((await flow.getByRole("listitem").count()) === 31, "Created vs completed has 31 days");
	await shot("trend-gadgets");
	await aria("trend-gadgets", gadgets);

	step("Created vs completed matches the project's Insights page over 30 days");
	const createdRows = await rpc("dashboards/gadgets/run", {
		id: (await rpc("dashboards/get", { id: found.id })).gadgets.find((g) => g.type === "createdCompleted").id,
	});
	await flow.getByRole("link", { name: `${seed.projectName} insights` }).click();
	await page.getByText("Done in this period:").waitFor();
	const insightsDone = Number((await page.getByText("Done in this period:").innerText()).match(/(\d+)/)[1]);
	expect((await page.getByRole("combobox", { name: "Period" }).textContent()).includes("30"), "the link opens Insights for the same 30 days");
	expect(insightsDone === gadgetCompleted && gadgetCompleted >= 1, `completed ${gadgetCompleted} = Insights "Done in this period" ${insightsDone}`);
	const items = await rpc("issues/search", { workspaceId: seed.workspaceId, query: `project:${seed.projectId}` });
	const createdIn30 = items.length;
	expect(createdRows.data.totals.created === gadgetCreated && gadgetCreated === createdIn30, `created ${gadgetCreated} = every item in the project, all made today (${createdIn30})`);
	await shot("insights-30-days");

	step("The cycle gadget's burn-up matches the cycle page's");
	await page.goBack();
	await sprint.getByRole("link", { name: `Sprint ${stamp}` }).click();
	await page.getByRole("heading", { name: `Sprint ${stamp}` }).waitFor();
	const pageBurnup = await page.getByRole("img", { name: /^Burn-up:/ }).getAttribute("aria-label");
	expect(pageBurnup === gadgetBurnup, `cycle page "${pageBurnup}" = gadget "${gadgetBurnup}"`);
	expect(/Burn-up: 3 of 8 points done/.test(gadgetBurnup), "3 of 8 points done, as set up");
	await shot("cycle-page");
	const withTrends = await rpc("dashboards/get", { id: found.id });
	const cycleRun = await rpc("dashboards/gadgets/run", { id: withTrends.gadgets.find((g) => g.type === "cycle").id });
	const burnupRpc = await rpc("cycles/burnup", { id: cycle.id });
	expect(JSON.stringify(cycleRun.data.burnup) === JSON.stringify(burnupRpc), "dashboards/gadgets/run returns the same days as cycles/burnup");
};
