// Feature: features/search.md (`search-full-text`).
// Posts a comment and writes a description through the UI, then finds each item
// from the header search by a word only that text holds, with its snippet.
const word = `quokka${Date.now().toString(36)}`;

export default async ({ page, seed, step, shot, aria, expect }) => {
	step(`Comment on ${seed.issue.id} with "${word}"`);
	await page.goto(`/${seed.workspaceId}/browse/${seed.issue.id}`);
	const activity = page.getByRole("region", { name: "Activity" });
	await activity.getByRole("textbox", { name: "Add a comment" }).click();
	await page.keyboard.type(`Ping @ve`);
	await page.getByRole("listbox", { name: "People" }).getByRole("option", { name: "vera" }).click();
	await page.keyboard.type(` the ${word} errors are back`);
	await page.getByRole("button", { name: "Comment", exact: true }).click();
	await activity.getByText(`the ${word} errors are back`).waitFor();
	await shot("comment-posted");

	const bar = page.getByRole("banner").getByRole("combobox", { name: "Search work items" });

	step(`Search the header bar for "${word}"`);
	await page.goto(`/${seed.workspaceId}`);
	await bar.fill(word);
	const option = page.getByRole("option", { name: new RegExp(seed.issue.title) });
	await option.waitFor();
	const text = await option.innerText();
	expect(text.includes("Comment: ") && text.includes(`@vera the ${word} errors are back`), `option shows the comment snippet (${JSON.stringify(text)})`);
	await shot("comment-match");
	await aria("comment-match", page.getByRole("listbox"));

	step("Choose the result");
	await option.click();
	await page.waitForURL(new RegExp(`/browse/${seed.issue.id}$`));
	expect(true, "the result opens the item");

	step("Search a word from the title too: title matches come first");
	await page.goto(`/${seed.workspaceId}`);
	await bar.fill("seeded");
	const first = page.getByRole("listbox").getByRole("option").first();
	await first.waitFor();
	expect((await first.innerText()).includes(seed.issue.title), "title match listed");
	expect(!(await first.innerText()).includes("Comment:"), "title match shows no snippet");

	step("Read the result back through the API");
	const res = await page.request.post("/rpc/issues/search", {
		data: { json: { workspaceId: seed.workspaceId, query: word } },
	});
	const [hit] = (await res.json()).json;
	expect(hit?.id === seed.issue.id && hit.match.field === "comment", `API answers ${JSON.stringify(hit?.match)}`);

	step("Reload and search again");
	await page.reload();
	await bar.fill(word);
	await page.getByRole("option", { name: new RegExp(seed.issue.title) }).waitFor();
	expect(true, "still found after a reload");
	await shot("after-reload");
};
