// Feature: features/cycles.md (`plan-drag`, `plan-select`, `plan-summary`).
// Drags an item into a cycle and back, adds three at once from the Backlog, and
// checks the total and velocity after each step, after a reload and in storage.
const run = Date.now();
const day = (base, offset) => new Date(Date.UTC(base, 0, 1) + offset * 864e5).toISOString().slice(0, 10);
// Each cycle spans two days from its base year. 1,800 slots keep the 2090 cycle
// inside the API's 1970-2100 range.
const slot = (run / 1000) % 1800 | 0;

export default async ({ page, seed, step, shot, aria, expect }) => {
	const rpc = async (path, json) => {
		const res = await page.request.post(`/rpc/${path}`, { data: { json } });
		const body = await res.json();
		if (!res.ok()) throw new Error(`${path}: ${res.status()} ${JSON.stringify(body)}`);
		return body.json;
	};
	const states = await rpc("states/find", { projectId: seed.projectId });
	const stateId = (name) => states.find((s) => s.name === name).id;
	const newItem = (title, estimate, extra = {}) =>
		rpc("issue/create", {
			title,
			description: "",
			state: stateId("Todo"),
			estimate,
			workspaceId: seed.workspaceId,
			projectId: seed.projectId,
			...extra,
		});

	step("Seed a finished 4-point cycle, a cycle to plan and four estimated backlog items");
	const past = await rpc("cycles/create", {
		projectId: seed.projectId,
		name: `Done ${run}`,
		startDate: day(2000, slot * 2),
		endDate: day(2000, slot * 2 + 1),
	});
	await newItem(`Finished ${run}`, 4, { cycleId: past.id, state: stateId("Done") });
	const cycle = await rpc("cycles/create", {
		projectId: seed.projectId,
		name: `Plan ${run}`,
		startDate: day(2090, slot * 2),
		endDate: day(2090, slot * 2 + 1),
	});
	const titles = { Alpha: 1, Bravo: 2, Charlie: 3, Delta: 5 };
	const name = (t) => `${t} ${run}`;
	const ids = {};
	for (const [t, estimate] of Object.entries(titles)) ids[t] = (await newItem(name(t), estimate)).id;

	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}/cycles/${cycle.id}?plan=true`);
	const backlog = page.getByRole("list", { name: "Backlog" });
	await backlog.waitFor();
	const paneOf = (heading) => page.locator("section", { has: page.getByRole("heading", { name: heading }) });
	const planned = paneOf("In this cycle");
	const summary = planned.locator("header p");
	const summaryStarts = async (text) => {
		await page.waitForFunction(([el, t]) => el.textContent.startsWith(t), [await summary.elementHandle(), text]);
		return summary.innerText();
	};
	await shot("planner-before");
	expect((await backlog.locator("li[role], li[tabindex]").count()) === 0, "rows stay plain list items with no extra tab stop");
	expect((await summary.innerText()) === "0 points · velocity 4 points", "the empty cycle shows the last cycle's velocity");

	const drag = async (title, toPane, label) => {
		const from = await page.getByRole("link", { name: name(title) }).boundingBox();
		const to = await toPane.boundingBox();
		await page.mouse.move(from.x + 10, from.y + from.height / 2);
		await page.mouse.down();
		await page.mouse.move(from.x + 30, from.y + from.height / 2, { steps: 5 });
		await page.mouse.move(to.x + to.width / 2, to.y + Math.min(80, to.height / 2), { steps: 15 });
		expect((await toPane.getAttribute("data-drop-target")) !== null, `${label}: the target pane is highlighted mid-drag`);
		await shot(`${label}-mid-drag`);
		await page.mouse.up();
		await page.waitForTimeout(100);
		expect((await page.locator("section[data-drop-target], li[data-dragging]").count()) === 0, `${label}: nothing stays highlighted after the drop`);
	};

	step("Drag Delta from the Backlog into the cycle");
	await drag("Delta", planned, "drag-in");
	await planned.getByRole("link", { name: name("Delta") }).waitFor();
	expect((await summaryStarts("5 points")) === "5 points · velocity 4 points · over velocity", "the total counts 5 points and flags it over velocity");
	expect(page.url().includes("plan=true"), "the drag did not follow the title link");
	await shot("drag-in-after");

	step("Drag Delta back to the Backlog");
	await drag("Delta", paneOf("Backlog"), "drag-out");
	await backlog.getByRole("link", { name: name("Delta") }).waitFor();
	expect((await summaryStarts("0 points")) === "0 points · velocity 4 points", "the total and the velocity flag reset");
	await shot("drag-out-after");

	step("Select Alpha, Bravo and Charlie and add them at once");
	for (const t of ["Alpha", "Bravo", "Charlie"]) await page.getByRole("checkbox", { name: `Select ${ids[t]}` }).click();
	await shot("three-selected");
	await aria("backlog-selected", paneOf("Backlog"));
	await page.getByRole("button", { name: "Add 3 to cycle" }).click();
	expect((await summaryStarts("6 points")) === "6 points · velocity 4 points · over velocity", "the total counts all three");
	expect((await page.getByRole("button", { name: /^Add \d+ to cycle$/ }).count()) === 0, "the batch button goes away");
	await shot("batch-after");
	await aria("planner-after", planned);

	step("Reload and read each item's stored cycle");
	await page.reload();
	await planned.getByRole("link", { name: name("Charlie") }).waitFor();
	expect((await planned.getByRole("listitem").count()) === 3, "three items stay planned after the reload");
	const { items: stored } = await rpc("issues/find", { projectId: seed.projectId });
	const cycleOf = (id) => stored.find((i) => i.id === id)?.cycleId ?? null;
	expect(["Alpha", "Bravo", "Charlie"].every((t) => cycleOf(ids[t]) === cycle.id), "Alpha, Bravo and Charlie are stored in the cycle");
	expect(cycleOf(ids.Delta) === null, "Delta is stored in no cycle");

	step("A plain click on a title still opens the item");
	await page.getByRole("link", { name: name("Delta") }).click();
	await page.waitForURL(`**/browse/${ids.Delta}`);
	expect(true, "the title link navigates");
};
