// Feature: features/dashboards.md (`dash-create`, `dash-gadget-add`,
// `dash-arrange`, `dash-persist`, `dash-phone`, `dash-trends`, `dash-share`,
// `dash-duplicate`, `dash-home`, `dash-workspace-home`, `dash-public`, `dash-count`,
// `dash-breakdown`, `dash-table`).
// Creates a dashboard from the sidebar, adds two Work items gadgets with
// different queries, moves and resizes them, reloads to see the same layout
// with current results, and checks the single column at phone width. Then adds
// a Created vs completed gadget and a current-cycle gadget and checks both
// against the project's Insights page and the cycle page. Then shares it; a
// second member opens it read-only, duplicates it and makes the copy their
// home; an admin sets the workspace's default home; and a signed-out visitor to
// the public workspace sees only the public project's items. Last, adds a
// count of open bugs, a donut of open items by assignee and a two-way table,
// clicks a donut segment through to the matching search, and looks at the
// charts in dark mode.
const stamp = Date.now();
const alpha = `Alpha${stamp}`;
const beta = `Beta${stamp}`;

export default async ({ page, seed, step, shot, aria, expect, evidenceDir }) => {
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

	await page.setViewportSize({ width: 1280, height: 900 });

	step("Share the dashboard from its menu");
	await page.goto(`/${seed.workspaceId}/dashboards/${found.id}`);
	await page.getByText("Private", { exact: true }).waitFor();
	await page.getByRole("button", { name: "More for this dashboard" }).click();
	await page.getByRole("menuitem", { name: "Share with workspace" }).click();
	await page.getByText("Shared with the workspace", { exact: true }).waitFor();
	expect((await rpc("dashboards/get", { id: found.id })).shared === 1, "dashboards/get says it's shared");
	await shot("shared");

	step("Setup: a second member, from an invite, in project VER");
	const invite = await rpc("workspaceInvites/create", { workspaceId: seed.workspaceId, role: "member" });
	const browser = page.context().browser();
	const origin = new URL(page.url()).origin;
	const memberContext = await browser.newContext({
		baseURL: origin,
		extraHTTPHeaders: { "x-csrf-token": "orpc" },
		viewport: { width: 1280, height: 900 },
	});
	const member = await memberContext.newPage();
	const signUp = await member.request.post("/rpc/auth/signUp", {
		data: {
			json: {
				email: `dash-member-${stamp}@example.test`,
				fullName: "Dash Member",
				displayName: `dashmember${stamp % 100000}`,
				password: "correct-horse-battery",
				inviteToken: invite.token,
			},
		},
	});
	expect(signUp.ok(), `member signed up (${signUp.status()})`);
	const me = (await (await member.request.post("/rpc/auth/me", { data: { json: {} } })).json()).json;
	await rpc("projectMembers/add", { projectId: seed.projectId, userId: me.user.id, role: "member" });
	const memberRpc = async (procedure, json) => {
		const res = await member.request.post(`/rpc/${procedure}`, { data: { json } });
		if (res.status() !== 200) throw new Error(`${procedure}: ${res.status()} ${await res.text()}`);
		return (await res.json()).json;
	};
	const memberShot = (label) => member.screenshot({ path: `${evidenceDir}/member-${label}.png`, fullPage: true });

	step("The member opens the shared dashboard from the sidebar: read-only");
	await member.goto(`/${seed.workspaceId}`);
	const sharedNav = member.getByRole("list", { name: "Shared dashboards" });
	await sharedNav.getByRole("link", { name: `Week ${stamp}` }).click();
	await member.getByRole("heading", { name: `Week ${stamp}` }).waitFor();
	const memberGadgets = member.getByRole("list", { name: "Gadgets" });
	await memberGadgets.getByRole("link", { name: `${alpha} second` }).waitFor();
	expect((await member.getByRole("button", { name: "Edit", exact: true }).count()) === 0, "no Edit button for the member");
	expect((await member.getByRole("button", { name: "Add gadget" }).count()) === 0, "no Add gadget for the member");
	await member.getByRole("button", { name: "More for this dashboard" }).click();
	await member.getByRole("menuitem", { name: "Duplicate" }).waitFor();
	expect((await member.getByRole("menuitem", { name: "Rename" }).count()) === 0, "no Rename in the member's menu");
	expect((await member.getByRole("menuitem", { name: "Delete" }).count()) === 0, "no Delete in the member's menu");
	await memberShot("shared-read-only");
	const renameRefused = await member.request.post("/rpc/dashboards/update", {
		data: { json: { id: found.id, name: "Taken over" } },
	});
	expect(renameRefused.status() === 403, `the API refuses the member's rename (${renameRefused.status()})`);

	step("The member duplicates it");
	await member.getByRole("menuitem", { name: "Duplicate" }).click();
	await member.getByRole("heading", { name: `Week ${stamp} (copy)` }).waitFor();
	await member.getByText("Private", { exact: true }).waitFor();
	await memberGadgets.getByRole("link", { name: `${alpha} second` }).waitFor();
	const copyId = new URL(member.url()).pathname.split("/").pop();
	const copy = await memberRpc("dashboards/get", { id: copyId });
	const layout = (dashboard) => JSON.stringify(dashboard.gadgets.map((g) => [g.type, g.title, g.width, g.height]));
	const original = await rpc("dashboards/get", { id: found.id });
	expect(
		copy.userId === me.user.id && copy.shared === 0 && copy.canEdit &&
			layout(copy) === layout(original) && layout(copy).startsWith('[["workItems","Betas",2,2],["workItems","Alphas",3,3]'),
		"the copy is the member's, private, editable, with the same gadgets and sizes",
	);
	await memberShot("copy");

	step("The member opens the copy as their home");
	await member.getByRole("button", { name: "More for this dashboard" }).click();
	await member.getByRole("menuitem", { name: "Open as my home" }).click();
	await member.getByText("· Your home page").waitFor();
	await member.getByRole("link", { name: "Home", exact: true }).click();
	await member.getByRole("heading", { name: `Week ${stamp} (copy)` }).waitFor();
	expect(new URL(member.url()).pathname === `/${seed.workspaceId}`, "Home is the workspace URL and shows the copy");
	await member.reload();
	await member.getByRole("heading", { name: `Week ${stamp} (copy)` }).waitFor();
	const memberHome = await memberRpc("dashboards/home", { workspaceId: seed.workspaceId });
	expect(memberHome.source === "personal" && memberHome.dashboard.id === copyId, "dashboards/home: the member's own choice, the copy");
	await memberShot("home-is-copy");

	step("There's a way back to the regular workspace page");
	await member.getByRole("link", { name: "Go to the workspace overview" }).click();
	await member.getByRole("heading", { name: "Verify Team" }).waitFor();
	await member.getByRole("note").filter({ hasText: "Home opens" }).waitFor();
	await memberShot("overview");

	step("An admin makes the shared dashboard the workspace's default home");
	await page.goto(`/${seed.workspaceId}/settings/workspace`);
	await page.getByRole("combobox", { name: "Home page" }).click();
	await page.getByRole("option", { name: `Week ${stamp}` }).click();
	await page.getByText("Home page saved.").first().waitFor();
	await shot("workspace-home-setting");
	await page.goto(`/${seed.workspaceId}`);
	await page.getByRole("heading", { name: `Week ${stamp}` }).waitFor();
	const adminHome = await rpc("dashboards/home", { workspaceId: seed.workspaceId });
	expect(adminHome.source === "workspace" && adminHome.dashboard.id === found.id, "the admin, with no choice of their own, opens the workspace default");
	await member.goto(`/${seed.workspaceId}`);
	await member.getByRole("heading", { name: `Week ${stamp} (copy)` }).waitFor();
	expect(true, "the member's own choice still wins over the default");

	step("A deleted home falls back: the member deletes the copy and gets the default");
	await member.goto(`/${seed.workspaceId}/dashboards/${copyId}`);
	await member.getByRole("button", { name: "More for this dashboard" }).click();
	await member.getByRole("menuitem", { name: "Delete" }).click();
	await member.getByRole("button", { name: "Delete dashboard" }).click();
	await member.getByRole("heading", { name: "Dashboards" }).waitFor();
	await member.goto(`/${seed.workspaceId}`);
	await member.getByRole("heading", { name: `Week ${stamp}`, exact: true }).waitFor();
	await memberShot("fallback-to-default");
	await memberContext.close();

	step("Setup: a private project with an item the Alphas query matches; instance and workspace made public");
	const privateKey = `DP${stamp % 1000}`.slice(0, 5);
	await rpc("project/create", {
		id: privateKey,
		name: "Dash private",
		description: "",
		access: "private",
		icon: "AppWindowIcon",
		workspaceId: seed.workspaceId,
	});
	const [privateState] = await rpc("states/find", { projectId: privateKey });
	await rpc("issue/create", {
		title: `${alpha} secret`,
		description: "",
		state: privateState.id,
		workspaceId: seed.workspaceId,
		projectId: privateKey,
	});
	await rpc("instance/update", { publicAccess: true });
	await rpc("workspace/update", { workspaceId: seed.workspaceId, public: true });
	await page.goto(`/${seed.workspaceId}/dashboards/${found.id}`);
	await gadgets.getByRole("link", { name: `${alpha} secret` }).waitFor();
	expect(true, "the admin's Alphas gadget lists the private project's item");

	step("A signed-out visitor opens the shared dashboard");
	const visitorContext = await browser.newContext({ baseURL: origin, viewport: { width: 1280, height: 900 } });
	const visitor = await visitorContext.newPage();
	await visitor.goto(`/${seed.workspaceId}/dashboards/${found.id}`);
	await visitor.getByRole("heading", { name: `Week ${stamp}` }).waitFor();
	const visitorGadgets = visitor.getByRole("list", { name: "Gadgets" });
	await visitorGadgets.getByRole("link", { name: `${alpha} second` }).waitFor();
	expect(
		(await visitorGadgets.getByRole("link", { name: `${alpha} secret` }).count()) === 0,
		"the visitor doesn't see the private project's item",
	);
	expect((await visitor.getByRole("button", { name: "More for this dashboard" }).count()) === 0, "no dashboard menu for the visitor");
	await visitor.getByText("Each gadget shows this workspace's public projects.").waitFor();
	await visitor.screenshot({ path: `${evidenceDir}/visitor-dashboard.png`, fullPage: true });
	const visitorRun = await visitor.request.post("/rpc/dashboards/gadgets/run", {
		data: { json: { id: stored.gadgets.find((g) => g.title === "Alphas").id } },
		headers: { "x-csrf-token": "orpc" },
	});
	const visitorTitles = (await visitorRun.json()).json.data.items.map((item) => item.title);
	expect(
		visitorTitles.length === 2 && !visitorTitles.includes(`${alpha} secret`),
		`gadgets/run as the visitor: ${JSON.stringify(visitorTitles)}`,
	);
	await visitorContext.close();

	// The chart gadgets, back on the admin's dashboard. A block of its own, so
	// its setup names don't clash with the trend gadgets'.
	await page.goto(`/${seed.workspaceId}/dashboards/${found.id}`);
	{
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
	}
};
