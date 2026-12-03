// Feature: features/search.md (`search-filters`).
// Builds `assignee:me is:overdue` from the header search's filter suggestions
// and checks it lists only the overdue item assigned to the signed-in admin,
// then shows the message for a filter the server can't use.
export default async ({ page, seed, step, shot, aria, expect }) => {
	const rpc = async (path, json) => {
		const res = await page.request.post(`/rpc/${path}`, { data: { json } });
		return (await res.json()).json;
	};

	step("Setup: assign VER-1 to vera, due in the past, plus an overdue unassigned item");
	const members = await rpc("workspaceMembers/find", { workspaceId: seed.workspaceId });
	const vera = members.find((member) => member.displayName === "vera");
	await rpc("issue/update", { id: seed.issue.id, assignee: vera.userId, dueDate: "2020-01-01" });
	const states = await rpc("states/find", { projectId: seed.projectId });
	const other = await rpc("issue/create", {
		title: "Overdue but nobody's",
		description: "",
		state: states[0].id,
		workspaceId: seed.workspaceId,
		projectId: seed.projectId,
	});
	await rpc("issue/update", { id: other.id, dueDate: "2020-01-01" });

	const bar = page.getByRole("banner").getByRole("combobox", { name: "Search work items" });
	const list = page.getByRole("listbox");

	step('Type "ass" and pick the assignee: suggestion');
	await page.goto(`/${seed.workspaceId}`);
	await bar.click();
	await page.keyboard.type("ass");
	await list.getByRole("option", { name: "assignee:", exact: true }).click();
	expect((await bar.inputValue()) === "assignee:", `the bar reads "assignee:" (${await bar.inputValue()})`);
	await shot("assignee-values");
	await aria("assignee-values", list);

	step("Pick assignee:me with the keyboard");
	await list.getByRole("option", { name: "assignee:me", exact: true }).waitFor();
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	expect((await bar.inputValue()) === "assignee:me ", `the bar reads "assignee:me " (${await bar.inputValue()})`);
	expect((await bar.getAttribute("aria-expanded")) === "true", "the suggestions stay open");

	step("Type is:ov and pick is:overdue");
	await page.keyboard.type("is:ov");
	await list.getByRole("option", { name: "is:overdue", exact: true }).click();
	expect((await bar.inputValue()) === "assignee:me is:overdue ", `the bar reads the whole query (${await bar.inputValue()})`);

	const mine = list.getByRole("option", { name: new RegExp(seed.issue.title) });
	await mine.waitFor();
	const options = await list.getByRole("option").allInnerTexts();
	expect(options.length === 1, `only VER-1 is listed (${JSON.stringify(options)})`);
	await shot("overdue-mine");
	await aria("overdue-mine", list);

	step("Choose the result");
	await mine.click();
	await page.waitForURL(new RegExp(`/browse/${seed.issue.id}$`));
	expect(true, "the result opens the item");

	step("An unknown label explains itself");
	await page.goto(`/${seed.workspaceId}`);
	await bar.fill("label:nope");
	const refusal = page.getByText("No project here has a label named “nope”.");
	await refusal.waitFor();
	expect(true, "the dropdown names the unknown label");
	await shot("unknown-label");

	step("A value that isn't allowed explains itself");
	await bar.fill("type:feature");
	await page.getByText("type:feature isn't one of type:task, type:bug, type:story, type:epic.").waitFor();
	expect(true, "the dropdown lists the allowed types");
	await shot("bad-type");

	step("Read the filtered search back through the API");
	const hits = await rpc("issues/search", { workspaceId: seed.workspaceId, query: "assignee:me is:overdue" });
	expect(hits.length === 1 && hits[0].id === seed.issue.id, `API answers ${JSON.stringify(hits.map((h) => h.id))}`);
};
