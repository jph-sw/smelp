// Feature: features/releases.md (`release-page`, `release-notes`,
// `release-open-items`, `release-timeline`).
// Opens a release from its row on the Releases tab, checks its progress, points
// and open-item warning, copies and downloads its release notes, marks it
// released while moving the open item to the next release, and finds it as a
// marker on the timeline.
// Release names get a unique suffix, since names are unique per project.
const tag = Date.now().toString(36);
const name = `3.0-${tag}`;
const next = `3.1-${tag}`;

export default async ({ page, seed, step, shot, aria, expect }) => {
	const rpc = async (path, json) => {
		const res = await page.request.post(`/rpc/${path}`, { data: { json } });
		return (await res.json()).json;
	};

	step(`Setup: releases ${name} (due 2027-01-15) and ${next}, and three items with fix release ${name}`);
	const release = await rpc("releases/create", {
		projectId: seed.projectId,
		name,
		releaseDate: "2027-01-15",
	});
	const nextRelease = await rpc("releases/create", { projectId: seed.projectId, name: next });
	const states = await rpc("states/find", { projectId: seed.projectId });
	const stateIn = (group) => states.find((s) => s.group === group).id;
	const item = (title, type, group, estimate) =>
		rpc("issue/create", {
			title: `${title} ${tag}`,
			description: "",
			state: stateIn(group),
			type,
			estimate,
			fixReleaseIds: [release.id],
			workspaceId: seed.workspaceId,
			projectId: seed.projectId,
		});
	const story = await item("Passkey sign-in", "story", "completed", 3);
	const bug = await item("Crash on save", "bug", "completed", 2);
	const task = await item("Write the docs", "task", "started", 5);

	step(`Open ${name} from its row on the Releases tab`);
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}/releases`);
	await page.getByRole("link", { name, exact: true }).click();
	await page.getByRole("heading", { name, level: 1 }).waitFor();
	expect(page.url().endsWith(`/releases/${release.id}`), "the row links to the release page");

	const progress = page.getByRole("progressbar", { name: "Release progress" });
	expect((await progress.getAttribute("aria-valuenow")) === "67", "progress is 2 of 3 done (67%)");
	expect(await page.getByText("10 points", { exact: true }).isVisible(), "story points total 10");
	const warning = page.getByRole("status").filter({ hasText: "1 work item isn't completed" });
	expect(await warning.getByRole("link", { name: task.id }).isVisible(), `the warning lists ${task.id}`);
	expect((await warning.getByRole("link", { name: story.id }).count()) === 0, "the warning leaves completed items out");
	for (const it of [story, bug, task]) {
		expect(await page.getByRole("main").getByText(it.title).first().isVisible(), `the list shows ${it.id}`);
	}
	await shot("release-page");
	await aria("release-page", page.getByRole("main"));

	step("Release notes: read, copy and download");
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.getByRole("button", { name: "Release notes" }).click();
	const dialog = page.getByRole("dialog", { name: `Release notes for ${name}` });
	const textarea = dialog.getByRole("textbox", { name: "Release notes Markdown" });
	await textarea.waitFor();
	const markdown = await textarea.inputValue();
	step(`Notes:\n${markdown}`);
	expect(markdown.startsWith(`# ${name}\n\nPlanned for 2027-01-15`), "the notes start with the release name and planned date");
	expect(
		markdown.indexOf("## Stories") < markdown.indexOf(story.id) &&
			markdown.indexOf(story.id) < markdown.indexOf("## Bugs") &&
			markdown.indexOf("## Bugs") < markdown.indexOf(bug.id),
		"the story is under Stories and the bug under Bugs",
	);
	expect(markdown.includes(`[${story.id}](`) && markdown.includes(`/browse/${story.id})`), "each key links to its item");
	expect(!markdown.includes(task.id) && !markdown.includes("## Tasks"), "the open task is left out");
	await shot("release-notes");
	await dialog.getByRole("button", { name: "Copy" }).click();
	await page.getByText("Release notes copied.").waitFor();
	const copied = await page.evaluate(() => navigator.clipboard.readText());
	expect(copied === markdown, "Copy puts the same Markdown on the clipboard");
	const [download] = await Promise.all([
		page.waitForEvent("download"),
		dialog.getByRole("button", { name: "Download" }).click(),
	]);
	expect(download.suggestedFilename() === `release-notes-${name}.md`, `Download saves ${download.suggestedFilename()}`);
	await page.keyboard.press("Escape");
	await dialog.waitFor({ state: "hidden" });

	step(`Mark ${name} released, moving the open item to ${next}`);
	await page.getByRole("button", { name: "Mark released" }).click();
	const ask = page.getByRole("dialog", { name: `Release ${name}?` });
	await ask.waitFor();
	expect(await ask.getByText("1 work item with this fix release isn't completed yet.").isVisible(), "it asks about the open item");
	await ask.getByRole("combobox", { name: "Open work items" }).click();
	await page.getByRole("option", { name: `Move them to ${next}` }).click();
	await shot("mark-released-ask");
	await ask.getByRole("button", { name: "Mark released" }).click();
	await ask.waitFor({ state: "hidden" });
	await page.getByText("Released", { exact: true }).waitFor();
	expect((await page.getByRole("status").filter({ hasText: "isn't completed" }).count()) === 0, "no open items are left on the page");
	await shot("after-release");

	const stored = await rpc("releases/get", { id: release.id });
	const moved = await rpc("issue/find", { issueId: task.id });
	const kept = await rpc("issue/find", { issueId: story.id });
	step(`Stored: ${stored.status}, ${task.id} → ${moved.fixReleaseIds}, ${story.id} → ${kept.fixReleaseIds}`);
	expect(stored.status === "released", "the release is stored released");
	expect(moved.fixReleaseIds.length === 1 && moved.fixReleaseIds[0] === nextRelease.id, `${task.id} now has fix release ${next}`);
	expect(kept.fixReleaseIds[0] === release.id, `${story.id} keeps ${name}`);

	step("Find the release on the timeline");
	await page.goto(`/${seed.workspaceId}/projects/${seed.projectId}/timeline`);
	const marker = page.getByRole("region", { name: "Releases" }).getByRole("link", { name: `${name}, released Jan 15, 2027` });
	await marker.waitFor();
	await shot("timeline");
	await aria("timeline-releases", page.getByRole("region", { name: "Releases" }));
	await marker.click();
	await page.getByRole("heading", { name, level: 1 }).waitFor();
	expect(true, "the marker opens the release page");
};
