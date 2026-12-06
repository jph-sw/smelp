// Feature: features/releases.md (`release-create`, `release-overdue`, `release-mark-released`, `release-archive`).
// Creates two releases on the Releases tab, marks one released and archives the
// other from their menus, then checks the groups after a reload and the stored rows.
// Release names get a unique suffix, since names are unique per project.
const tag = Date.now().toString(36);
const first = `2.4-${tag}`;
const second = `2.5-${tag}`;

export default async ({ page, seed, step, shot, aria, expect }) => {
	step("Open the project and its Releases tab");
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}`);
	await page.getByRole("link", { name: "Releases" }).click();
	await page.getByRole("heading", { name: "Releases", level: 1 }).waitFor();
	await shot("releases-empty");

	step(`Create release ${first}, due 2026-11-30 (in the past)`);
	await page.getByRole("button", { name: "New release" }).click();
	const dialog = page.getByRole("dialog", { name: "New release" });
	await dialog.waitFor();
	await dialog.getByRole("textbox", { name: "Name" }).fill(first);
	await dialog.getByLabel("Release date").fill("2026-11-30");
	await shot("dialog-filled");
	await dialog.getByRole("button", { name: "Create release" }).click();
	await dialog.waitFor({ state: "hidden" });

	step(`Create release ${second} with no date`);
	await page.getByRole("button", { name: "New release" }).click();
	await dialog.waitFor();
	await dialog.getByRole("textbox", { name: "Name" }).fill(second);
	await dialog.getByRole("button", { name: "Create release" }).click();
	await dialog.waitFor({ state: "hidden" });

	const unreleased = page.getByRole("region", { name: /^Unreleased/ });
	const released = page.getByRole("region", { name: /^Released/ });
	await unreleased.getByText(first, { exact: true }).waitFor();
	expect(await unreleased.getByRole("listitem").filter({ hasText: first }).getByText(/Overdue/).isVisible(), "the past-due release is marked overdue");
	expect(await unreleased.getByRole("listitem").filter({ hasText: second }).getByText("No release date").isVisible(), "the undated release shows no date");
		await shot("two-unreleased");
	await aria("two-unreleased", page.getByRole("main"));

	step(`Mark ${first} released from its menu`);
	await page.getByRole("button", { name: `More for ${first}` }).click();
	await page.getByRole("menuitem", { name: "Mark released" }).click();
	await released.getByText(first, { exact: true }).waitFor();
	expect((await unreleased.getByText(first, { exact: true }).count()) === 0, "the released one left the unreleased group");
	expect((await released.getByText(/Overdue/).count()) === 0, "no overdue mark once released");
	await shot("after-release");
	await aria("after-release", page.getByRole("main"));

	step(`Archive ${second}`);
	await page.getByRole("button", { name: `More for ${second}` }).click();
	await page.getByRole("menuitem", { name: "Archive" }).click();
	await page.getByRole("region", { name: /^Archived/ }).getByText(second, { exact: true }).waitFor();

	step("Reload and check it stuck");
	await page.reload();
	await page.getByRole("region", { name: /^Released/ }).getByText(first, { exact: true }).waitFor();
	expect(await page.getByRole("region", { name: /^Released/ }).getByRole("listitem").filter({ hasText: first }).getByText(/Released: Nov 30, 2026/).isVisible(), "release date kept");
	await shot("after-reload");

	const res = await page.request.post("/rpc/releases/find", { data: { json: { projectId: seed.projectId } } });
	const body = await res.json();
	const rows = body.json.map((r) => `${r.name}:${r.status}:${r.releaseDate}`);
	step(`Stored: ${rows.join(", ")}`);
	expect(rows.includes(`${first}:released:2026-11-30`) && rows.includes(`${second}:archived:null`), "stored rows match");
};
