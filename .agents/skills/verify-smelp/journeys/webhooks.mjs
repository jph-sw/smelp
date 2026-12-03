// Feature: features/webhooks.md (`webhook-add`, `webhook-deliver`, `webhook-log`, `webhook-pause`, `webhook-chat`).
// Launch with WEBHOOK_ALLOW_PRIVATE_ADDRESSES=true, since the listener is on 127.0.0.1.
// Adds a project webhook from its settings page, changes VER-1's state on the
// item page, and checks a local listener got a delivery whose signature checks
// out with the secret the page showed. Then a failed delivery and redeliver,
// and a Discord preset webhook that posts a test message and a state change.
import { createHmac } from "node:crypto";
import { createServer } from "node:http";

export default async ({ page, seed, step, shot, aria, expect }) => {
	const received = [];
	let answer = 200;
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			received.push({ url: req.url, headers: req.headers, body });
			res.writeHead(answer).end("ok");
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const url = `http://127.0.0.1:${server.address().port}/hook`;
	const waitFor = async (count) => {
		for (let i = 0; i < 50 && received.length < count; i++) {
			await new Promise((r) => setTimeout(r, 100));
		}
	};

	try {
		step("Open the project's settings and its Webhooks page from the nav");
		await page.goto(`/${seed.workspaceId}/settings/projects/${seed.projectId}`);
		await page.getByRole("link", { name: "Webhooks" }).click();
		await page.getByRole("heading", { name: "Webhooks", level: 1 }).waitFor();
		await shot("webhooks-empty");

		step("Add a webhook for every event");
		await page.getByRole("textbox", { name: "Payload URL" }).fill(url);
		expect(
			await page.getByRole("checkbox", { name: "State changed" }).isChecked(),
			"every event starts ticked",
		);
		await page.getByRole("checkbox", { name: "Comment edited" }).click();
		expect(
			!(await page
				.getByRole("checkbox", { name: "All work item events" })
				.isChecked()),
			"unticking one event unticks All",
		);
		await page.getByRole("checkbox", { name: "All work item events" }).click();
		await shot("form-filled");
		await page.getByRole("button", { name: "Add webhook" }).click();
		const card = page.getByRole("region", { name: url });
		await card.waitFor();
		const secret = await card
			.getByRole("textbox", { name: "Secret" })
			.inputValue();
		expect(secret.startsWith("whsec_"), "the secret shows once");
		await shot("webhook-added");
		await aria("webhook-card", card);

		step("Move VER-1 to In Progress on its page");
		await page.goto(`/${seed.workspaceId}/browse/${seed.issue.id}`);
		await page.getByRole("combobox", { name: "State" }).click();
		await page.getByRole("option", { name: "In Progress" }).click();
		await waitFor(1);
		const delivery = received.find(
			(d) => d.headers["x-smelp-event"] === "issue.status_changed",
		);
		expect(delivery !== undefined, "the listener got issue.status_changed");
		const expected = `sha256=${createHmac("sha256", secret)
			.update(`${delivery.headers["x-smelp-timestamp"]}.${delivery.body}`)
			.digest("hex")}`;
		expect(
			delivery.headers["x-smelp-signature"] === expected,
			"its signature checks out with the shown secret",
		);
		const body = JSON.parse(delivery.body);
		expect(
			body.entityId === seed.issue.id && body.payload.newName === "In Progress",
			`body names ${seed.issue.id} moving to In Progress`,
		);

		step("A failing receiver shows in the log, and Redeliver sends it again");
		answer = 500;
		await page.getByRole("combobox", { name: "State" }).click();
		await page.getByRole("option", { name: "Todo" }).click();
		await waitFor(2);
		answer = 200;

		await page.goto(
			`/${seed.workspaceId}/settings/projects/${seed.projectId}/webhooks`,
		);
		await card.getByRole("button", { name: "Recent deliveries" }).click();
		const log = card.getByRole("list", { name: "Recent deliveries" });
		await log.getByText(/Retrying, 1 attempt so far \(500\)/).waitFor();
		await shot("log-with-failure");
		await aria("log-with-failure", log);
		const before = received.length;
		await log.getByRole("button", { name: "Redeliver" }).first().click();
		await waitFor(before + 1);
		expect(received.length === before + 1, "Redeliver sent it again");

		step("Pause the webhook, reload, and check it stays paused");
		const toggle = card.getByRole("switch", { name: "Active" });
		await toggle.click();
		await page.waitForFunction(
			(el) => el.getAttribute("aria-checked") === "false",
			await toggle.elementHandle(),
		);
		await page.reload();
		expect(
			!(await page
				.getByRole("region", { name: url })
				.getByRole("switch", { name: "Active" })
				.isChecked()),
			"paused across a reload",
		);
		await shot("paused");

		const res = await page.request.post("/rpc/webhooks/find", {
			data: {
				json: { workspaceId: seed.workspaceId, projectId: seed.projectId },
			},
		});
		const stored = (await res.json()).json.webhooks.find((w) => w.url === url);
		expect(
			stored?.active === false && !("secret" in stored),
			"stored webhook is paused and its secret isn't read back",
		);

		step("Add a Discord preset webhook, which starts on the chat events");
		const discordUrl = `${url}?to=discord`;
		await page.getByRole("combobox", { name: "Send as" }).click();
		await page.getByRole("option", { name: "Discord" }).click();
		await page.getByRole("textbox", { name: "Payload URL" }).fill(discordUrl);
		expect(
			(await page
				.getByRole("checkbox", { name: "State changed" })
				.isChecked()) &&
				!(await page
					.getByRole("checkbox", { name: "Work item edited" })
					.isChecked()),
			"a chat preset ticks created, state changed and commented only",
		);
		await shot("discord-form");
		await page.getByRole("button", { name: "Add webhook" }).click();
		const discordCard = page.getByRole("region", { name: discordUrl });
		await discordCard.getByText(/^Discord: /).waitFor();
		await aria("discord-card", discordCard);

		const toDiscord = () =>
			received.filter((d) => d.url.includes("to=discord"));
		await discordCard
			.getByRole("button", { name: "Send test message" })
			.click();
		await page.getByText("Test message sent.").waitFor();
		const test = JSON.parse(toDiscord()[0]?.body ?? "{}");
		expect(
			test.embeds?.[0]?.description?.includes("connected this webhook"),
			"Send test message posted a Discord embed",
		);
		await shot("discord-test-sent");

		step("Move VER-1 to Done; Discord gets a readable embed with its link");
		await page.goto(`/${seed.workspaceId}/browse/${seed.issue.id}`);
		await page.getByRole("combobox", { name: "State" }).click();
		await page.getByRole("option", { name: "Done" }).click();
		for (let i = 0; i < 50 && toDiscord().length < 2; i++) {
			await new Promise((r) => setTimeout(r, 100));
		}
		const embed = JSON.parse(toDiscord()[1]?.body ?? "{}").embeds?.[0];
		expect(
			embed?.title === `${seed.issue.id} ${seed.issue.title}` &&
				embed.url?.endsWith(`/${seed.workspaceId}/browse/${seed.issue.id}`) &&
				embed.description ===
					`**vera** moved ${seed.issue.id} from Todo to Done`,
			`embed reads "${embed?.description}" and links ${embed?.url}`,
		);
		const link = await page.request.get(new URL(embed.url).pathname);
		expect(link.ok(), "the embed's link opens in smelp");

		step("The workspace has its own Webhooks page");
		await page.goto(`/${seed.workspaceId}/settings/workspace`);
		await page.getByRole("link", { name: "Webhooks" }).click();
		await page.getByRole("heading", { name: "Webhooks", level: 1 }).waitFor();
		await page.getByText("No webhooks yet.").waitFor();
		await shot("workspace-webhooks");
	} finally {
		server.close();
	}
};
