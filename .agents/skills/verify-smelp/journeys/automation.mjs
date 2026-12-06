// Feature: features/automation.md (`automation-build`, `automation-run`, `automation-log`, `automation-toggle`, `automation-broken`, `automation-starting-points`, `automation-relations`, `automation-schedule`).
// Builds "when an item is created, if type:bug priority:urgent, add label hot"
// in project settings, creates a matching bug and a non-matching task from the
// dialog, and checks the label, the timeline and the rule's run log. Then the
// label is deleted, the rule shows as broken, and the next bug is skipped.
// Then "Complete the parent" from its starting point completes a parent when
// its last sub-item is done, and a weekly notify rule is built and read back.
export default async ({ page, seed, step, shot, aria, expect }) => {
	const suffix = Date.now();
	const ruleName = `Hot bugs ${suffix}`;
	const labelName = `hot-${suffix}`;
	const settings = `/${seed.workspaceId}/settings/projects/${seed.projectId}`;
	const board = `/${seed.workspaceId}/projects/${seed.projectId}`;
	const rpc = async (path, json) => {
		const res = await page.request.post(`/rpc/${path}`, { data: { json } });
		return (await res.json()).json;
	};

	step("Setup, not under test: a label for the rule to add");
	const label = await rpc("labels/create", {
		projectId: seed.projectId,
		name: labelName,
		color: "#ef4444",
	});

	step("Open the project's settings and its Automation page from the nav");
	await page.goto(settings);
	await page.getByRole("link", { name: "Automation" }).click();
	await page.getByRole("heading", { name: "Automation", level: 1 }).waitFor();
	const starting = page.getByRole("list", { name: "Starting points" });
	for (const name of [
		"Assign on state change",
		"Label urgent bugs",
		"Comment when moved to Done",
		"Complete the parent when all sub-items are done",
		"Start the parent when a sub-item starts",
	]) {
		expect(
			(await starting.getByRole("button", { name: new RegExp(name) }).count()) === 1,
			`offers the "${name}" starting point`,
		);
	}
	await shot("automation-empty");

	step("A starting point fills the editor");
	await starting.getByRole("button", { name: /Comment when moved to Done/ }).click();
	expect(
		(await page.getByRole("textbox", { name: "Rule name" }).inputValue()) ===
			"Comment when moved to Done",
		"the starting point names the rule",
	);
	expect(
		(await page.getByRole("combobox", { name: "To state" }).innerText()).includes("Done"),
		"it waits for items to enter Done",
	);
	await shot("starting-point");
	await page.getByRole("button", { name: "Cancel" }).click();

	step("Build the rule from a blank one");
	await page.getByRole("button", { name: "Blank rule" }).click();
	await page.getByRole("textbox", { name: "Rule name" }).fill(ruleName);
	expect(
		(await page.getByRole("combobox", { name: "Trigger" }).innerText()).includes(
			"An item is created",
		),
		"the trigger starts at An item is created",
	);
	const query = page.getByRole("combobox", { name: "Search the item must match" });
	await query.fill("type:bug prio");
	await page.getByRole("option", { name: "priority:" }).waitFor();
	await shot("query-suggestions");
	await query.fill("type:bug priority:urgent");
	await query.press("Escape");
	const tokens = page.getByRole("list", { name: "How the search reads" });
	expect(
		(await tokens.getByRole("listitem").allInnerTexts()).join(" ") ===
			"type:bug priority:urgent",
		"the search's filters are highlighted",
	);
	await page.getByRole("combobox", { name: "Action 1" }).click();
	await page.getByRole("option", { name: "Add a label" }).click();
	await page.getByRole("combobox", { name: "Label" }).click();
	await page.getByRole("option", { name: labelName }).click();
	await shot("rule-filled");
	await aria("rule-editor", page.getByRole("region", { name: "Add a rule" }));
	await page.getByRole("button", { name: "Add rule" }).click();
	const card = page.getByRole("region", { name: ruleName });
	await card.waitFor();
	expect(
		(await card.innerText()).includes(
			`When an item is created, if it matches type:bug priority:urgent: add label ${labelName}.`,
		),
		"the card describes the rule",
	);
	expect((await card.innerText()).includes("Hasn't run yet."), "it hasn't run yet");
	await shot("rule-added");

	step("Create an urgent bug and a plain task from the dialog");
	async function create(title, { type, priority } = {}) {
		await page.getByRole("button", { name: "New work item" }).click();
		const dialog = page.getByRole("dialog", { name: "New work item" });
		await dialog.waitFor();
		await dialog.getByRole("textbox", { name: "Title" }).fill(title);
		if (type) {
			await dialog.getByRole("combobox", { name: "Type", exact: true }).click();
			await page.getByRole("option", { name: type }).click();
		}
		if (priority) {
			await dialog.getByRole("combobox", { name: "Priority", exact: true }).click();
			await page.getByRole("option", { name: priority }).click();
		}
		await dialog.getByRole("button", { name: "Create work item" }).click();
		await dialog.waitFor({ state: "hidden" });
	}
	await page.goto(board);
	await page.getByRole("heading", { name: seed.projectName }).waitFor();
	const bugTitle = `Checkout crashes ${suffix}`;
	const taskTitle = `Tidy the readme ${suffix}`;
	await create(bugTitle, { type: "Bug", priority: "Urgent" });
	await create(taskTitle);
	await page.waitForTimeout(500);

	const byTitle = async (title) => {
		const found = await rpc("issues/search", {
			workspaceId: seed.workspaceId,
			query: title,
		});
		return found.find((issue) => issue.title === title);
	};
	const bug = await byTitle(bugTitle);
	const task = await byTitle(taskTitle);
	const hot = await rpc("issues/search", {
		workspaceId: seed.workspaceId,
		query: `label:${labelName}`,
	});
	expect(
		hot.map((issue) => issue.id).join() === bug.id,
		`only the bug ${bug.id} has the label, not the task ${task.id}`,
	);

	step("The bug's page shows the label and names the rule in the timeline");
	await page.goto(`/${seed.workspaceId}/browse/${bug.id}`);
	const activity = page.getByRole("region", { name: "Activity" });
	await activity.getByText(`Automation: ${ruleName}`).first().waitFor();
	expect(
		(await page.getByRole("main").getByText(labelName, { exact: true }).count()) >= 1,
		"the label shows on the item",
	);
	await shot("bug-labelled");
	await aria("bug-activity", activity);

	step("The rule's card shows the last run, and its run log lists it");
	await page.goto(`${settings}/automation`);
	await card.waitFor();
	expect(
		(await card.innerText()).includes(`on ${bug.id}: Succeeded`),
		"the card shows the last run on the bug, succeeded",
	);
	await card.getByRole("button", { name: "Run log" }).click();
	const log = card.getByRole("list", { name: "Run log" });
	await log.waitFor();
	const lines = await log.getByRole("listitem").allInnerTexts();
	expect(
		lines.length === 1 && lines[0].includes(bug.id) && lines[0].includes("Succeeded"),
		`the run log has one line, ${bug.id} Succeeded`,
	);
	await shot("run-log");
	await aria("rule-card", card);

	step("Pause and resume it with the Enabled switch, and reload");
	const enabled = card.getByRole("switch", { name: "Enabled" });
	await enabled.click();
	await page.waitForFunction(
		(name) =>
			document
				.querySelector(`section[aria-label="${name}"] [role=switch]`)
				?.getAttribute("aria-checked") === "false",
		ruleName,
	);
	let [stored] = (await rpc("automationRules/find", { projectId: seed.projectId })).filter(
		(rule) => rule.name === ruleName,
	);
	expect(stored.enabled === false, "the paused rule is stored as disabled");
	await enabled.click();
	await page.waitForTimeout(300);
	await page.reload();
	await card.waitFor();
	expect(
		(await card.getByRole("switch", { name: "Enabled" }).getAttribute("aria-checked")) ===
			"true",
		"enabled again after a reload",
	);

	step("Delete the label: the rule shows as broken and skips the next bug");
	await rpc("labels/delete", { id: label.id });
	await page.reload();
	await card.waitFor();
	const text = await card.innerText();
	expect(text.includes("Broken"), "the card says Broken");
	expect(
		text.includes("The label it adds was deleted."),
		"it says what's missing",
	);
	await shot("rule-broken");
	await card.getByRole("button", { name: "Edit" }).click();
	expect(
		(await card.getByRole("combobox", { name: "Label" }).innerText()).includes(
			"Deleted, pick another",
		),
		"the editor asks for another label",
	);
	expect(
		await card.getByRole("button", { name: "Save" }).isDisabled(),
		"it can't be saved until one is picked",
	);
	await card.getByRole("button", { name: "Cancel" }).click();
	await page.goto(board);
	await page.getByRole("heading", { name: seed.projectName }).waitFor();
	const secondTitle = `Payment fails ${suffix}`;
	await create(secondTitle, { type: "Bug", priority: "Urgent" });
	await page.waitForTimeout(500);
	const second = await byTitle(secondTitle);
	[stored] = (await rpc("automationRules/find", { projectId: seed.projectId })).filter(
		(rule) => rule.name === ruleName,
	);
	expect(
		stored.lastRun?.issueId === second.id && stored.lastRun?.outcome === "skipped",
		`the rule skipped ${second.id}`,
	);

	step("Setup, not under test: a parent with one done and one open sub-item");
	const states = await rpc("states/find", { projectId: seed.projectId });
	const stateId = (name) => states.find((state) => state.name === name).id;
	const newItem = async (title, state, parentId) => {
		const created = await rpc("issue/create", {
			title,
			description: "",
			state: stateId(state),
			type: "task",
			workspaceId: seed.workspaceId,
			projectId: seed.projectId,
		});
		if (parentId) await rpc("issue/update", { id: created.id, parentId });
		return created;
	};
	const parent = await newItem(`Launch page ${suffix}`, "Todo");
	await newItem(`Write the copy ${suffix}`, "Done", parent.id);
	const lastSub = await newItem(`Pick the photos ${suffix}`, "Todo", parent.id);

	step('Build "Complete the parent" from its starting point');
	await page.goto(`${settings}/automation`);
	await page
		.getByRole("list", { name: "Starting points" })
		.getByRole("button", {
			name: /Complete the parent when all sub-items are done/,
		})
		.click();
	const editorRegion = page.getByRole("region", { name: "Add a rule" });
	expect(
		(
			await editorRegion.getByRole("combobox", { name: "Trigger" }).innerText()
		).includes("A sub-item changes state"),
		"it waits for a sub-item to change state",
	);
	expect(
		(await editorRegion
			.getByRole("checkbox", { name: "All its sub-items are done" })
			.getAttribute("aria-checked")) === "true",
		"it checks that all sub-items are done",
	);
	expect(
		(
			await editorRegion
				.getByRole("combobox", { name: "State", exact: true })
				.innerText()
		).includes("Done"),
		"it moves the item to Done",
	);
	expect(
		(
			await editorRegion
				.getByRole("combobox", { name: "Which items step 1 changes" })
				.innerText()
		).includes("This item"),
		"it acts on the item the sub-item belongs to",
	);
	await shot("complete-parent-editor");
	await editorRegion.getByRole("button", { name: "Add rule" }).click();
	const parentCard = page.getByRole("region", { name: "Complete the parent" });
	await parentCard.waitFor();
	expect(
		(await parentCard.innerText()).includes(
			"When one of an item's sub-items changes state, if all its sub-items are done: move it to Done.",
		),
		"the card describes the rule",
	);

	step(`Complete the last sub-item ${lastSub.id} with the State combobox`);
	await page.goto(`/${seed.workspaceId}/browse/${lastSub.id}`);
	await page.getByRole("combobox", { name: "State" }).click();
	await page.getByRole("option", { name: "Done", exact: true }).click();
	let parentState;
	for (let i = 0; i < 40 && parentState !== stateId("Done"); i++) {
		await page.waitForTimeout(150);
		parentState = (await rpc("issue/find", { issueId: parent.id }))?.state;
	}
	expect(
		parentState === stateId("Done"),
		`the parent ${parent.id} moved to Done`,
	);
	await page.goto(`/${seed.workspaceId}/browse/${parent.id}`);
	const parentActivity = page.getByRole("region", { name: "Activity" });
	await parentActivity
		.getByText("Automation: Complete the parent")
		.first()
		.waitFor();
	expect(
		(await parentActivity.innerText()).includes(
			"Automation: Complete the parent",
		),
		"the parent's timeline names the rule",
	);
	await shot("parent-completed");
	await aria("parent-activity", parentActivity);

	step("Build a weekly scheduled rule that notifies vera");
	const weeklyName = `Friday nudge ${suffix}`;
	await page.goto(`${settings}/automation`);
	await page.getByRole("button", { name: "Blank rule" }).click();
	await editorRegion
		.getByRole("textbox", { name: "Rule name" })
		.fill(weeklyName);
	await editorRegion.getByRole("combobox", { name: "Trigger" }).click();
	await page.getByRole("option", { name: "On a schedule" }).click();
	expect(
		(await editorRegion.innerText()).includes(
			"The hour is in the server's time zone.",
		),
		"the form says the hour is the server's",
	);
	await editorRegion.getByRole("combobox", { name: "How often" }).click();
	await page.getByRole("option", { name: "Every week" }).click();
	await editorRegion.getByRole("combobox", { name: "Weekday" }).click();
	await page.getByRole("option", { name: "Friday" }).click();
	await editorRegion
		.getByRole("combobox", { name: "Hour, in the server's time zone" })
		.click();
	await page.getByRole("option", { name: "16:00" }).click();
	await editorRegion
		.getByRole("combobox", { name: "Search the item must match" })
		.fill("is:open");
	await editorRegion.getByRole("combobox", { name: "Action 1" }).click();
	await page.getByRole("option", { name: "Send to a webhook" }).click();
	expect(
		(await editorRegion.innerText()).includes(
			"This project has no webhooks yet.",
		),
		"send to a webhook says the project has none",
	);
	expect(
		(await editorRegion
			.getByRole("link", { name: "Webhooks" })
			.getAttribute("href")) === `${settings}/webhooks`,
		"and links to the Webhooks page",
	);
	await editorRegion.getByRole("combobox", { name: "Action 1" }).click();
	await page.getByRole("option", { name: "Notify someone" }).click();
	await editorRegion.getByRole("combobox", { name: "Who to notify" }).click();
	await page.getByRole("option", { name: "vera" }).click();
	await shot("weekly-editor");
	await aria("weekly-editor", editorRegion);
	await editorRegion.getByRole("button", { name: "Add rule" }).click();
	const weeklyCard = page.getByRole("region", { name: weeklyName });
	await weeklyCard.waitFor();
	expect(
		(await weeklyCard.innerText()).includes(
			"When it's 16:00 server time on a Friday, if it matches is:open: notify vera about it.",
		),
		"the card describes the weekly rule",
	);
	await page.reload();
	await weeklyCard.waitFor();
	const [weekly] = (
		await rpc("automationRules/find", { projectId: seed.projectId })
	).filter((rule) => rule.name === weeklyName);
	expect(
		weekly.trigger.type === "schedule" &&
			weekly.trigger.frequency === "weekly" &&
			weekly.trigger.weekday === 5 &&
			weekly.trigger.hour === 16 &&
			weekly.actions.length === 1 &&
			weekly.actions[0].type === "notify" &&
			weekly.actions[0].to === "user" &&
			weekly.conditions.query === "is:open",
		`stored as weekly on Friday at 16 with a notify action: ${JSON.stringify(weekly.trigger)} ${JSON.stringify(weekly.actions)}`,
	);
	await shot("weekly-added");

	step("Phone width and dark mode");
	await page.setViewportSize({ width: 375, height: 812 });
	await page.emulateMedia({ colorScheme: "dark" });
	await page.goto(`${settings}/automation`);
	await card.waitFor();
	await card.getByRole("button", { name: "Run log" }).click();
	await card.getByRole("list", { name: "Run log" }).waitFor();
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth > window.innerWidth,
	);
	expect(!overflow, "no sideways scroll at 375px");
	await shot("phone-dark-list");
	await card.getByRole("button", { name: "Edit" }).click();
	await shot("phone-dark-editor");
	await page.getByRole("button", { name: "Cancel" }).click();
	await page.getByRole("button", { name: "Blank rule" }).click();
	await page.getByRole("combobox", { name: "Search the item must match" }).fill(
		"type:bug colour:red",
	);
	await shot("phone-dark-new-rule");
	await page.getByRole("button", { name: "Cancel" }).click();
	await weeklyCard.getByRole("button", { name: "Edit" }).click();
	expect(
		!(await page.evaluate(
			() => document.documentElement.scrollWidth > window.innerWidth,
		)),
		"no sideways scroll with the schedule editor open at 375px",
	);
	await shot("phone-dark-schedule-editor");
	await weeklyCard
		.getByRole("listitem", { name: "Then" })
		.scrollIntoViewIfNeeded();
	await shot("phone-dark-schedule-actions");
	await page.emulateMedia({ colorScheme: "light" });
	await page.setViewportSize({ width: 1280, height: 900 });
};
