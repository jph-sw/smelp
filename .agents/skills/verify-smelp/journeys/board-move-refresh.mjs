// Feature: features/work-items.md (`item-state`, from the board).
// SMELP-144: a move on the board shows on the item page and in My work at once,
// with their refetches held back so a cached copy would show. Run it once per instance,
// since it moves VER-1 to In Progress.
export default async ({ page, seed, step, shot, aria, expect }) => {
	const key = seed.issue.id;
	const state = page.getByRole("combobox", { name: "State", exact: true });
	const activity = page.getByRole("region", { name: "Activity" });
	const myWork = page.getByRole("region", { name: "My work" });

	step("Assign the item to vera on its page, so it is in My work");
	await page.goto(`/${seed.workspaceId}/browse/${key}`);
	await state.waitFor();
	await page.getByRole("combobox", { name: /^Assignee:/ }).click();
	await page.getByRole("option", { name: /vera/ }).click();
	await activity.getByText(/assigned/).first().waitFor();
	expect((await state.innerText()).includes("Backlog"), "item starts in Backlog");

	step("Open Home in the app, so My work is cached");
	await page.getByRole("link", { name: "Home" }).click();
	await myWork.getByText(`${key} in ${seed.projectName}, Backlog`).waitFor();
	await shot("my-work-before");

	step("Open the board and move the card to In Progress from its menu");
	await page.getByRole("link", { name: seed.projectName, exact: true }).first().click();
	await page.getByRole("heading", { name: seed.projectName }).waitFor();
	await shot("board-before");
	await page.getByRole("button", { name: `Move ${key} to another state` }).focus();
	await page.keyboard.press("Enter");
	const saved = page.waitForResponse((r) => r.url().includes("/rpc/issue/update"));
	await page.getByRole("menuitemradio", { name: "In Progress" }).click();
	await saved;
	await page.waitForTimeout(1000);
	await shot("board-after");

	step("Hold back every later fetch of the item, its activity and My work by 5s");
	const held = [];
	await page.route(/\/rpc\/(issue\/find|activity\/findForIssue|issues\/findMine)$/, async (route) => {
		held.push(new URL(route.request().url()).pathname);
		await new Promise((r) => setTimeout(r, 5000));
		await route.continue().catch(() => {});
	});

	step("Open the card: the page shows the new state and the move in its activity");
	await page.getByRole("button", { name: new RegExp(`^Task ${key} `) }).click();
	await state.waitFor();
	const shownState = await state.innerText();
	const activityText = await activity.innerText();
	await shot("item-on-open");
	await aria("activity-on-open", activity);
	expect(shownState.includes("In Progress"), `state on open reads In Progress (got ${shownState.trim()})`);
	expect(/In Progress/.test(activityText), "activity on open has the state change");

	step("Open Home: My work shows the new state");
	await page.getByRole("link", { name: "Home" }).click();
	await myWork.waitFor();
	const myWorkText = await myWork.innerText();
	await shot("my-work-after");
	expect(myWorkText.includes(`${key} in ${seed.projectName}, In Progress`), "My work reads In Progress on open");
	step(`fetches held while checking: ${JSON.stringify(held)}`);

	step("Reload the item: the state persisted");
	await page.unroute(/\/rpc\//);
	await page.goto(`/${seed.workspaceId}/browse/${key}`);
	await state.waitFor();
	expect((await state.innerText()).includes("In Progress"), "In Progress after reload");
};
