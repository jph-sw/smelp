// Feature: features/work-items.md (`item-sub-item-progress`).
// SMELP-292: an epic's card and list row show how many sub-items are done,
// and the count updates when one is finished on the board.
const epicTitle = `Launch epic ${Date.now()}`;

export default async ({ page, seed, step, shot, aria, expect }) => {
	const rpc = async (path, json) => {
		const res = await page.request.post(`/rpc/${path}`, { data: { json } });
		if (res.status() !== 200) throw new Error(`${path}: ${res.status()} ${await res.text()}`);
		return (await res.json()).json;
	};
	step("Set up an epic with two sub-items through the API (not under test)");
	const states = await rpc("states/find", { projectId: seed.projectId });
	const backlog = states.find((s) => s.name === "Backlog").id;
	const base = { description: "", state: backlog, workspaceId: seed.workspaceId, projectId: seed.projectId };
	const epic = await rpc("issue/create", { ...base, title: epicTitle, type: "epic" });
	const childA = await rpc("issue/create", { ...base, title: "First part", parentId: epic.id });
	await rpc("issue/create", { ...base, title: "Second part", parentId: epic.id });

	step("Open the board: the epic card shows 0 of 2");
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}`);
	await page.getByRole("heading", { name: seed.projectName }).waitFor();
	const epicCard = page.getByRole("button", { name: new RegExp(`^Epic ${epic.id} `) });
	await epicCard.waitFor();
	expect((await epicCard.getByTitle("0 of 2 sub-items done").innerText()).includes("0/2"), "epic card shows 0/2");
	const plainCard = page.getByRole("button", { name: new RegExp(`^Task ${childA.id} `) });
	expect((await plainCard.getByTitle(/sub-items done/).count()) === 0, "a card without sub-items shows no count");
	await shot("board-before");
	await aria("epic-card-before", epicCard);

	step(`Finish ${childA.id} from its card menu`);
	await page.getByRole("button", { name: `Move ${childA.id} to another state` }).focus();
	await page.keyboard.press("Enter");
	const saved = page.waitForResponse((r) => r.url().includes("/rpc/issue/update"));
	await page.getByRole("menuitemradio", { name: "Done" }).click();
	await saved;
	await epicCard.getByTitle("1 of 2 sub-items done").waitFor({ timeout: 5000 });
	expect((await epicCard.getByTitle("1 of 2 sub-items done").innerText()).includes("1/2"), "epic card updates to 1/2 without a reload");
	await shot("board-after");
	await aria("epic-card-after", epicCard);

	step("List view: the epic row shows 1 of 2, across a reload");
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}?view=list`);
	const row = page.getByRole("row").filter({ has: page.getByRole("link", { name: epicTitle, exact: true }) });
	await row.waitFor();
	expect((await row.getByTitle("1 of 2 sub-items done").innerText()).includes("1/2"), "list row shows 1/2");
	await aria("list-row", row);
	await shot("list");

	step("Phone width list (two-line rows)");
	await page.setViewportSize({ width: 390, height: 800 });
	await page.reload();
	await row.waitFor();
	expect(await row.getByTitle("1 of 2 sub-items done").isVisible(), "count visible on a phone row");
	await shot("list-phone");

	step("Read back the board query");
	const { items } = await rpc("issues/find", { projectId: seed.projectId });
	const stored = items.find((i) => i.id === epic.id).subItems;
	expect(stored.done === 1 && stored.total === 2, `issues/find returns ${JSON.stringify(stored)}`);
};
