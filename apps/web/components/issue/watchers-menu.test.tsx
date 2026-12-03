import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { ProjectMember } from "@smelp/db";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { watchersQueryOptions } from "#/lib/data/issue";
import {
	cleanup,
	render,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/dom";
import { WatchersMenu } from "./watchers-menu";

const member = (userId: string, displayName: string) =>
	({
		userId,
		displayName,
		fullName: displayName,
		image: null,
	}) as ProjectMember;

const me = member("me", "Me");
const ada = member("ada", "Ada");
const grace = member("grace", "Grace");
const members = [me, grace, ada];

const watcher = ({ userId, displayName }: ProjectMember) => ({
	id: userId,
	name: displayName,
	image: null,
});

let watching: ProjectMember[];
let added: string[];

beforeEach(() => {
	watching = [me, grace];
	added = [];
	spyOn(globalThis, "fetch").mockImplementation((async (request: Request) => {
		const { pathname } = new URL(request.url);
		if (pathname === "/rpc/issue/addWatcher") {
			const { json } = await request.json();
			added.push(json.userId);
			const person = members.find((m) => m.userId === json.userId);
			if (person) watching = [...watching, person];
		}
		return new Response(JSON.stringify({ json: snapshot() }), {
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch);
});

afterEach(() => {
	cleanup();
	(globalThis.fetch as unknown as { mockRestore: () => void }).mockRestore();
});

function snapshot() {
	return {
		watching: watching.includes(me),
		canWatch: true,
		count: watching.length,
		watchers: watching.map(watcher),
	};
}

function renderMenu() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { staleTime: Infinity, retry: false } },
	});
	queryClient.setQueryData(["auth", "me"], { id: me.userId });
	queryClient.setQueryData(
		watchersQueryOptions({ issueId: "WEB-1" }).queryKey,
		snapshot(),
	);
	render(
		<QueryClientProvider client={queryClient}>
			<WatchersMenu issueId="WEB-1" members={members} />
		</QueryClientProvider>,
	);
	return userEvent.setup();
}

describe("WatchersMenu", () => {
	test("lists who watches, marking you", async () => {
		const user = renderMenu();
		await user.click(
			screen.getByRole("button", { name: "Watching, 2 watchers" }),
		);

		const dialog = screen.getByRole("dialog", { name: "Watchers" });
		const names = within(dialog)
			.getAllByRole("listitem")
			.map((item) => item.textContent);
		expect(names).toEqual([
			expect.stringMatching(/Me\(you\)$/),
			expect.stringMatching(/Grace$/),
		]);
		expect(
			within(dialog).getByRole("button", { name: "Stop watching" }),
		).toBeTruthy();
	});

	test("adds a project member who isn't watching yet, from the keyboard", async () => {
		const user = renderMenu();
		await user.click(
			screen.getByRole("button", { name: "Watching, 2 watchers" }),
		);
		await user.click(screen.getByRole("combobox", { name: "Add watcher" }));

		const options = screen.getAllByRole("option").map((o) => o.textContent);
		expect(options).toEqual([expect.stringContaining("Ada")]);

		await user.keyboard("{Enter}");
		await waitFor(() => expect(added).toEqual([ada.userId]));
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Watching, 3 watchers" }),
			).toBeTruthy(),
		);
		expect(screen.getByRole("dialog", { name: "Watchers" })).toBeTruthy();
		expect(document.activeElement).toBe(
			screen.getByRole("combobox", { name: "Add watcher" }),
		);
	});
});
