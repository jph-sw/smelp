// Feature: features/releases.md (`release-on-item`, `release-filter`,
// `release-column`, `release-search`, `release-delete`).
// Sets a fix release on VER-1 from its sidebar, finds it through the board's Fix
// release filter, the list's Fix release column and `release:` in the header
// search, checks Affects release shows only on a bug and the New work item
// dialog offers Fix release, then deletes the release and reads the timeline.
// Release names get a unique suffix, since names are unique per project.
const tag = Date.now().toString(36);
const name = `2.4-${tag}`;

export default async ({ page, seed, step, shot, aria, expect }) => {
	const rpc = async (path, json) => {
		const res = await page.request.post(`/rpc/${path}`, { data: { json } });
		return (await res.json()).json;
	};

	step(`Setup: release ${name}, and a bug with no release`);
	const release = await rpc("releases/create", { projectId: seed.projectId, name });
	const states = await rpc("states/find", { projectId: seed.projectId });
	const bug = await rpc("issue/create", {
		title: `Bug without a release ${tag}`,
		description: "",
		state: states[0].id,
		type: "bug",
		workspaceId: seed.workspaceId,
		projectId: seed.projectId,
	});
	await rpc("issue/update", { id: seed.issue.id, type: "task", fixReleaseIds: [] });

	step(`Open ${seed.issue.id} and pick ${name} as its fix release`);
	await page.goto(`/${seed.workspaceId}/browse/${seed.issue.id}`);
	const planning = page.getByRole("region", { name: "Planning" });
	await planning.waitFor();
	expect((await planning.getByRole("combobox", { name: /^Affects release/ }).count()) === 0, "a task has no Affects release picker");
	await planning.getByRole("combobox", { name: /^Fix release/ }).click();
	await page.getByRole("option", { name }).click();
	await page.keyboard.press("Escape");
	await planning.getByRole("combobox", { name: `Fix release: ${name}` }).waitFor();
	await page.getByText(`added the fix release ${name}`).waitFor();
	expect(true, "the sidebar names the release and the timeline logs it");
	await shot("item-fix-release");
	await aria("planning", planning);

	step("Reload and check it stuck");
	await page.reload();
	await planning.getByRole("combobox", { name: `Fix release: ${name}` }).waitFor();
	const stored = await rpc("issue/find", { issueId: seed.issue.id });
	expect(JSON.stringify(stored.fixReleaseIds) === JSON.stringify([release.id]), `stored fixReleaseIds is [${release.id}]`);

	step("A bug shows Affects release");
	await page.goto(`/${seed.workspaceId}/browse/${bug.id}`);
	await planning.getByRole("combobox", { name: /^Affects release/ }).waitFor();
	expect(true, "the bug has an Affects release picker");

	step(`Filter the board by fix release ${name}`);
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}`);
	await page.getByRole("combobox", { name: "Filter by fix release" }).click();
	await page.getByRole("option", { name }).click();
	await page.waitForURL(/release=/);
	await page.getByText(seed.issue.title).first().waitFor();
	await page.getByText(bug.title).waitFor({ state: "detached" });
	await page.getByText(/^1 of \d+ work items$/).waitFor();
	expect(true, "the bug without a release is filtered out (1 of N work items)");
	await shot("board-filtered");

	step("The list's Columns menu adds a Fix release column");
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}?view=list`);
	await page.getByRole("button", { name: "Columns" }).click();
	await page.getByRole("menuitemcheckbox", { name: "Fix release" }).click();
	await page.keyboard.press("Escape");
	const table = page.getByRole("table", { name: "Work items" });
	await table.getByRole("columnheader", { name: "Fix release" }).waitFor();
	const row = table.getByRole("row").filter({ hasText: seed.issue.title });
	expect(await row.getByText(name, { exact: true }).isVisible(), "the row shows the release name");
	await shot("list-fix-release-column");

	step(`Search release:"${name}" in the header`);
	await page.goto(`/${seed.workspaceId}`);
	const bar = page.getByRole("banner").getByRole("combobox", { name: "Search work items" });
	await bar.click();
	await page.keyboard.type(`release:"${name}"`);
	const list = page.getByRole("listbox");
	await list.getByRole("option", { name: new RegExp(seed.issue.title) }).waitFor();
	const options = await list.getByRole("option").allInnerTexts();
	expect(options.length === 1, `only ${seed.issue.id} is found (${JSON.stringify(options)})`);
	await shot("search-release");
	await page.keyboard.press("Escape");

	step("The New work item dialog offers Fix release");
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}`);
	await page.getByRole("button", { name: "New work item" }).first().click();
	const dialog = page.getByRole("dialog", { name: "New work item" });
	await dialog.getByRole("combobox", { name: /^Fix release/ }).waitFor();
	expect(true, "the dialog has a Fix release picker");
	await shot("new-item-dialog");
	await page.keyboard.press("Escape");

	step(`Delete ${name} on the Releases tab`);
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}/releases`);
	await page.getByRole("button", { name: `More for ${name}` }).click();
	await page.getByRole("menuitem", { name: "Delete" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Delete release" }).click();
	await page.getByText(name, { exact: true }).waitFor({ state: "hidden" });

	step("The item lost the release and its timeline says why");
	await page.goto(`/${seed.workspaceId}/browse/${seed.issue.id}`);
	await page.getByText(`deleted the release ${name}, taking it off this work item`).waitFor();
	const after = await rpc("issue/find", { issueId: seed.issue.id });
	expect(after.fixReleaseIds.length === 0, "stored fixReleaseIds is empty");
	await shot("after-delete");
};
