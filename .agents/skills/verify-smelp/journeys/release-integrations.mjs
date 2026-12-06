// Feature: features/releases.md (`release-mcp`, `release-import`,
// `release-feed`) and features/webhooks.md (`webhook-release`).
// An MCP client lists the project's releases, creates one, sets it on VER-1 by
// name and marks it released; the workspace activity feed then reads "released
// <name> in Verification", and the webhook form offers the release events.
// Then a Jira CSV with Fix Version/s and Affects Version/s goes through the
// import page: the review lists the releases, and the import creates and sets them.
// Names and the Jira key get a unique suffix, so the journey can run again.
const tag = Date.now().toString(36);
const name = `3.0-${tag}`;
const letters = tag
	.replace(/[^a-z]/g, "")
	.toUpperCase()
	.padEnd(3, "Q")
	.slice(-3);
const jiraKey = `J${letters}`;

const jiraCsv = [
	"Summary,Issue key,Issue Type,Status,Project key,Project name,Fix Version/s,Fix Version/s,Affects Version/s",
	`Ship login,${jiraKey}-1,Story,To Do,${jiraKey},Jira ${letters},2.4,2.5 beta,`,
	`Crash on save,${jiraKey}-2,Bug,To Do,${jiraKey},Jira ${letters},2.5 BETA,,2.3`,
].join("\r\n");

export default async ({ page, seed, step, shot, aria, expect, evidenceDir }) => {
	const rpc = async (path, json) => {
		const res = await page.request.post(`/rpc/${path}`, { data: { json } });
		return (await res.json()).json;
	};

	step("Setup: an API token for the MCP client");
	const { token } = await rpc("apiTokens/create", {
		name: `Journey ${tag}`,
		expiresInDays: null,
	});
	const mcp = async (tool, args) => {
		const res = await page.request.post("/mcp", {
			headers: {
				authorization: `Bearer ${token}`,
				accept: "application/json, text/event-stream",
				"content-type": "application/json",
			},
			data: {
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: tool, arguments: args },
			},
		});
		const text = await res.text();
		const body = JSON.parse(
			text.includes("data:") ? text.split("data:").at(-1).trim() : text,
		);
		const result = body.result;
		if (result.isError) throw new Error(`${tool}: ${result.content[0].text}`);
		return JSON.parse(result.content[0].text);
	};

	step(`MCP: create_release ${name}, then list_releases`);
	const created = await mcp("create_release", {
		project: seed.projectId,
		name,
		releaseDate: "2026-12-24",
	});
	expect(created.status === "unreleased", "create_release returns an unreleased release");
	const listed = await mcp("list_releases", { project: seed.projectId });
	expect(listed.some((release) => release.name === name), `list_releases names ${name}`);

	step(`MCP: update_work_item ${seed.issue.id} with fixReleases [${name}]`);
	const item = await mcp("update_work_item", {
		key: seed.issue.id,
		fixReleases: [name],
	});
	expect(JSON.stringify(item.fixReleases) === JSON.stringify([name]), "get_work_item shape names the fix release");
	const filtered = await mcp("list_work_items", { project: seed.projectId, release: name });
	expect(filtered.items.some((entry) => entry.key === seed.issue.id), "list_work_items finds it by release");
	let unknown = "";
	try {
		await mcp("update_work_item", { key: seed.issue.id, fixReleases: ["no-such"] });
	} catch (error) {
		unknown = error.message;
	}
	expect(unknown.includes(`Releases:`) && unknown.includes(name), `an unknown name lists the releases: ${unknown}`);

	step("MCP: update_release status released");
	const released = await mcp("update_release", {
		project: seed.projectId,
		release: name,
		status: "released",
	});
	expect(released.status === "released" && released.releaseDate === "2026-12-24", "released, keeping its date");
	const releaseId = (await rpc("releases/find", { projectId: seed.projectId })).find(
		(release) => release.name === name,
	).id;
	const stored = await rpc("issue/find", { issueId: seed.issue.id });
	expect(stored.fixReleaseIds.includes(releaseId), "the stored item has the release");

	step("The workspace activity feed reads the release going out");
	await page.goto(`/${seed.workspaceId}/settings/workspace/activity`);
	const sentence = page.getByText(`released ${name} in`, { exact: false });
	await sentence.first().waitFor();
	expect(true, `the feed says "released ${name} in Verification"`);
	await page.getByText(`added the fix release ${name}`, { exact: false }).first().waitFor();
	expect(true, "the feed also shows the fix release set over MCP");
	await shot("feed-release-released");

	step("The webhook form offers the release events");
	await page.goto(`/${seed.workspaceId}/settings/workspace/webhooks`);
	for (const label of ["Release added", "Release removed", "Release released"]) {
		await page.getByRole("checkbox", { name: label }).waitFor();
	}
	expect(true, "Release added, Release removed and Release released are checkboxes");
	await shot("webhook-release-events");

	step(`Jira import: upload a CSV for ${jiraKey} with Fix Version/s and Affects Version/s`);
	const fs = await import("node:fs/promises");
	const csvPath = `${evidenceDir}/jira-${jiraKey}.csv`;
	await fs.writeFile(csvPath, jiraCsv);
	await page.goto(`/${seed.workspaceId}/settings/workspace/import`);
	await page.getByRole("heading", { name: "Import from Jira" }).waitFor();
	const inputs = page.locator('input[type="file"]');
	const count = await inputs.count();
	let uploaded = false;
	for (let index = 0; index < count && !uploaded; index++) {
		const input = inputs.nth(index);
		if ((await input.getAttribute("accept"))?.includes("csv")) {
			await input.setInputFiles(csvPath);
			uploaded = true;
		}
	}
	if (!uploaded) await inputs.first().setInputFiles(csvPath);
	await page.getByRole("heading", { name: "Review the import" }).waitFor();
	const versions = page.getByText("Jira versions to releases");
	await versions.waitFor();
	for (const release of ["2.4", "2.5 beta", "2.3"]) {
		await page.getByText(release, { exact: true }).first().waitFor();
	}
	expect(true, "the review lists 2.4, 2.5 beta and 2.3 as releases to create");
	await shot("import-review-releases");
	await aria("import-review");

	step("Import, then read the releases back");
	await page.getByRole("button", { name: /^Import 2 work items/ }).click();
	const dialog = page.getByRole("alertdialog", { name: "Import into this workspace?" });
	await dialog.getByRole("button", { name: "Import" }).click();
	await page.getByText("Import finished").waitFor();
	await shot("import-finished");
	const releases = await rpc("releases/find", { projectId: jiraKey });
	expect(
		JSON.stringify(releases.map((release) => release.name)) === JSON.stringify(["2.4", "2.5 beta", "2.3"]),
		`${jiraKey} has releases ${releases.map((r) => r.name).join(", ")}`,
	);
	const idOf = (n) => releases.find((release) => release.name === n).id;
	const bug = await rpc("issue/find", { issueId: `${jiraKey}-2` });
	expect(
		JSON.stringify(bug.fixReleaseIds) === JSON.stringify([idOf("2.5 beta")]) &&
			JSON.stringify(bug.affectsReleaseIds) === JSON.stringify([idOf("2.3")]),
		`${jiraKey}-2 has fix release 2.5 beta and affected release 2.3`,
	);

	step(`Open ${jiraKey}-2 and see both releases in the sidebar`);
	await page.goto(`/${seed.workspaceId}/browse/${jiraKey}-2`);
	const planning = page.getByRole("region", { name: "Planning" });
	await planning.getByRole("combobox", { name: "Fix release: 2.5 beta" }).waitFor();
	await planning.getByRole("combobox", { name: "Affects release: 2.3" }).waitFor();
	expect(true, "the imported bug shows Fix release 2.5 beta and Affects release 2.3");
	await shot("imported-item-releases");
};
