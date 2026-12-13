import { describe, expect, test } from "bun:test";
import type { Api } from "../src/api";
import { CliError, type Deps, type GitResult, run } from "../src/commands";

const STATES = [
	{ id: "s-backlog", name: "Backlog", group: "backlog", isDefault: 1 },
	{ id: "s-progress", name: "In Progress", group: "started", isDefault: 0 },
	{ id: "s-done", name: "Done", group: "completed", isDefault: 0 },
];

const FIELDS = [
	{ id: "f-customer", name: "Customer", type: "text", options: [] },
	{
		id: "f-platforms",
		name: "Platforms",
		type: "multi_select",
		options: [
			{ id: "o-web", name: "Web" },
			{ id: "o-ios", name: "iOS" },
		],
	},
	{ id: "f-score", name: "Score", type: "number", options: [] },
	{ id: "f-reviewer", name: "Reviewer", type: "person", options: [] },
	{ id: "f-signed", name: "Signed off", type: "checkbox", options: [] },
];

function setup(overrides: { git?: (args: string[]) => GitResult } = {}) {
	const issue = {
		id: "ABC-12",
		title: "Copy item key",
		type: "story",
		priority: "none",
		state: "s-backlog",
		assignee: "u1",
		parentId: null,
		description: "Some detail",
		workspaceId: "team",
		projectId: "ABC",
		customFields: {} as Record<string, unknown>,
		fixReleaseIds: [] as string[],
		affectsReleaseIds: [] as string[],
	};
	const calls: { update: unknown[]; create: unknown[]; git: string[][] } = {
		update: [],
		create: [],
		git: [],
	};
	const api = {
		auth: { me: async () => ({ user: { displayName: "vera" } }) },
		workspaces: { find: async () => [{ id: "team" }] },
		issues: {
			findMine: async () => ({
				items: [
					{ id: "ABC-1", stateName: "Todo", title: "Older", updatedAt: 1 },
					{
						id: "ABC-2",
						stateName: "In Progress",
						title: "Newer",
						updatedAt: 2,
					},
				],
				next: null,
			}),
			find: async () => ({
				items: [
					{
						id: "ABC-1",
						state: "s-backlog",
						title: "Open one",
						fixReleaseIds: ["r-24"],
					},
					{
						id: "ABC-2",
						state: "s-done",
						title: "Done one",
						fixReleaseIds: ["r-25"],
					},
				],
				next: null,
			}),
		},
		states: { find: async () => STATES },
		project: { find: async () => ({ id: "ABC", workspaceId: "team" }) },
		projectMembers: {
			find: async () => [
				{ userId: "u1", displayName: "vera", email: "vera@example.test" },
			],
		},
		customFields: { find: async () => FIELDS },
		releases: {
			find: async () => [
				{ id: "r-24", name: "2.4" },
				{ id: "r-25", name: "2.5" },
			],
		},
		issue: {
			find: async ({ issueId }: { issueId: string }) => {
				if (issueId !== issue.id) throw new Error(`unexpected ${issueId}`);
				return issue;
			},
			update: async (input: { state?: string }) => {
				calls.update.push(input);
				if (input.state) issue.state = input.state;
				return issue;
			},
			create: async (input: unknown) => {
				calls.create.push(input);
				return { id: "ABC-13" };
			},
		},
	} as unknown as Api;
	const output: string[] = [];
	const opened: string[] = [];
	const saved: unknown[] = [];
	const deps: Deps = {
		config: { url: "https://smelp.test", token: "smelp_abc" },
		api: () => api,
		saveConfig: async (config) => {
			saved.push(config);
			return "/home/u/.config/smelp/config.json";
		},
		removeConfig: async () => {},
		readToken: async () => "smelp_new\n",
		interactive: false,
		browserLogin: async () => ({
			token: "smelp_oauth",
			refreshToken: "smelpr_refresh",
			clientId: "client-1",
		}),
		git:
			overrides.git ??
			((args) => {
				calls.git.push(args);
				// No branch of that name exists yet.
				return {
					ok: args[0] !== "rev-parse" || args[1] !== "--verify",
					output: "",
				};
			}),
		openUrl: (url) => opened.push(url),
		out: (text) => output.push(text),
	};
	return { deps, calls, output, opened, saved, issue };
}

describe("smelp start", () => {
	test("creates the item's branch and moves it to In Progress", async () => {
		const { deps, calls, output } = setup();
		await run(["start", "abc-12"], deps);
		expect(calls.git).toContainEqual(["switch", "-c", "abc-12-copy-item-key"]);
		expect(calls.update).toEqual([{ id: "ABC-12", state: "s-progress" }]);
		expect(output.join("\n")).toContain("Moved ABC-12 to In Progress");
	});

	test("switches to an existing branch and leaves a started item alone", async () => {
		const { deps, calls, issue } = setup({
			git: (args) => {
				calls.git.push(args);
				return { ok: true, output: "" };
			},
		});
		issue.state = "s-progress";
		await run(["start", "ABC-12"], deps);
		expect(calls.git).toContainEqual(["switch", "abc-12-copy-item-key"]);
		expect(calls.update).toEqual([]);
	});

	test("doesn't move the item when git can't switch", async () => {
		const { deps, calls } = setup({
			git: (args) => ({
				ok: args[0] !== "switch" && args[1] !== "--verify",
				output: "error: local changes would be overwritten",
			}),
		});
		await expect(run(["start", "ABC-12"], deps)).rejects.toThrow(
			"local changes would be overwritten",
		);
		expect(calls.update).toEqual([]);
	});

	test("refuses outside a git repository", async () => {
		const { deps, calls } = setup({ git: () => ({ ok: false, output: "" }) });
		await expect(run(["start", "ABC-12"], deps)).rejects.toThrow(CliError);
		expect(calls.update).toEqual([]);
	});
});

describe("smelp ls", () => {
	test("lists my items newest first", async () => {
		const { deps, output } = setup();
		await run(["ls"], deps);
		expect(output[0]?.split("\n")).toEqual([
			"ABC-2  In Progress  Newer",
			"ABC-1  Todo         Older",
		]);
	});

	test("lists a project's open items, or all with --all", async () => {
		const open = setup();
		await run(["ls", "abc"], open.deps);
		expect(open.output[0]).toBe("ABC-1  Backlog  Open one");

		const all = setup();
		await run(["ls", "ABC", "--all"], all.deps);
		expect(all.output[0]?.split("\n")).toHaveLength(2);
	});

	test("--release keeps the items with that fix release", async () => {
		const done = setup();
		await run(["ls", "ABC", "--all", "--release", "2.5"], done.deps);
		expect(done.output[0]).toBe("ABC-2  Done  Done one");

		const open = setup();
		await run(["ls", "ABC", "-r", "2.5"], open.deps);
		expect(open.output[0]).toBe(
			"ABC has no open work items with the fix release 2.5.",
		);
	});

	test("--release refuses a name the project has no release for", async () => {
		const { deps } = setup();
		await expect(run(["ls", "ABC", "--release", "9"], deps)).rejects.toThrow(
			'No release "9" in ABC. Releases: 2.4, 2.5',
		);
		await expect(run(["ls", "--release", "2.4"], deps)).rejects.toThrow(
			"--release needs a project",
		);
	});
});

describe("smelp new, show and open", () => {
	test("new creates the item in the default state", async () => {
		const { deps, calls, output } = setup();
		await run(["new", "abc", "Fix", "the", "thing", "-t", "bug"], deps);
		expect(calls.create).toEqual([
			{
				projectId: "ABC",
				workspaceId: "team",
				title: "Fix the thing",
				description: "",
				state: "s-backlog",
				type: "bug",
			},
		]);
		expect(output[0]).toBe(
			"Created ABC-13 in Backlog\nhttps://smelp.test/team/browse/ABC-13",
		);
	});

	test("new leaves checking the type to the project's own types", async () => {
		const { deps, calls } = setup();
		await run(["new", "ABC", "x", "--type", "Incident"], deps);
		expect(calls.create).toMatchObject([{ type: "Incident" }]);
	});

	test("show prints the item", async () => {
		const { deps, output } = setup();
		await run(["show", "ABC-12"], deps);
		expect(output[0]).toBe(
			[
				"ABC-12  Copy item key",
				"story · Backlog · assigned to vera",
				"https://smelp.test/team/browse/ABC-12",
				"",
				"Some detail",
			].join("\n"),
		);
	});

	test("show lists the item's custom fields that have a value", async () => {
		const { deps, output, issue } = setup();
		issue.customFields = {
			"f-customer": "Acme",
			"f-platforms": ["o-web", "o-ios"],
			"f-reviewer": "u1",
			"f-signed": false,
		};
		await run(["show", "ABC-12"], deps);
		expect(output[0]).toBe(
			[
				"ABC-12  Copy item key",
				"story · Backlog · assigned to vera",
				"https://smelp.test/team/browse/ABC-12",
				"",
				"Customer:    Acme",
				"Platforms:   Web, iOS",
				"Reviewer:    vera",
				"Signed off:  No",
				"",
				"Some detail",
			].join("\n"),
		);
	});

	test("show lists the item's fix and affected releases", async () => {
		const { deps, output, issue } = setup();
		issue.fixReleaseIds = ["r-25"];
		issue.affectsReleaseIds = ["r-24", "r-gone"];
		issue.customFields = { "f-customer": "Acme" };
		await run(["show", "ABC-12"], deps);
		expect(output[0]).toBe(
			[
				"ABC-12  Copy item key",
				"story · Backlog · assigned to vera",
				"https://smelp.test/team/browse/ABC-12",
				"",
				"Fix release:      2.5",
				"Affects release:  2.4, a removed release",
				"Customer:         Acme",
				"",
				"Some detail",
			].join("\n"),
		);
	});

	test("new sets custom fields from --field", async () => {
		const { deps, calls } = setup();
		await run(
			[
				"new",
				"ABC",
				"Fielded",
				"--field",
				"customer=Acme Corp",
				"-f",
				"Platforms=web, iOS",
				"--field",
				"Score=3.5",
				"--field",
				"Reviewer=vera@example.test",
				"--field",
				"Signed off=yes",
			],
			deps,
		);
		expect(calls.create[0]).toMatchObject({
			customFields: {
				"f-customer": "Acme Corp",
				"f-platforms": ["o-web", "o-ios"],
				"f-score": 3.5,
				"f-reviewer": "u1",
				"f-signed": true,
			},
		});
	});

	test("new refuses a --field it can't read", async () => {
		const { deps } = setup();
		await expect(
			run(["new", "ABC", "x", "--field", "Colour=red"], deps),
		).rejects.toThrow('No field "Colour". Fields: Customer, Platforms');
		await expect(
			run(["new", "ABC", "x", "--field", "Platforms=Linux"], deps),
		).rejects.toThrow('Platforms has no option "Linux"');
		await expect(
			run(["new", "ABC", "x", "--field", "Score=many"], deps),
		).rejects.toThrow("Score takes a number");
		await expect(
			run(["new", "ABC", "x", "--field", "Customer"], deps),
		).rejects.toThrow("--field takes Name=value");
	});

	test("open opens the item's page", async () => {
		const { deps, opened } = setup();
		await run(["open", "ABC-12"], deps);
		expect(opened).toEqual(["https://smelp.test/team/browse/ABC-12"]);
	});

	test("a malformed key is refused before any call", async () => {
		const { deps } = setup();
		await expect(run(["show", "nope"], deps)).rejects.toThrow("like ABC-12");
	});
});

describe("smelp login", () => {
	test("checks the token and saves it", async () => {
		const { deps, saved, output } = setup();
		deps.config = {};
		await run(["login", "--url", "https://smelp.test/"], deps);
		expect(saved).toEqual([{ url: "https://smelp.test", token: "smelp_new" }]);
		expect(output[0]).toContain("as vera");
	});

	test("signs in through the browser at a terminal", async () => {
		const { deps, saved } = setup();
		deps.config = {};
		deps.interactive = true;
		await run(["login", "--url", "https://smelp.test"], deps);
		expect(saved).toEqual([
			{
				url: "https://smelp.test",
				token: "smelp_oauth",
				refreshToken: "smelpr_refresh",
				clientId: "client-1",
			},
		]);
	});

	test("--token asks for an API token even at a terminal", async () => {
		const { deps, saved } = setup();
		deps.interactive = true;
		deps.browserLogin = () => {
			throw new Error("should not open the browser");
		};
		await run(["login", "--token"], deps);
		expect(saved).toEqual([{ url: "https://smelp.test", token: "smelp_new" }]);
	});

	test("commands need a login", async () => {
		const { deps } = setup();
		deps.config = {};
		await expect(run(["ls"], deps)).rejects.toThrow("Not signed in");
	});
});

describe("smelp --version", () => {
	test("prints the release version without needing a login", async () => {
		const { version } = await import("../../../package.json");
		const { deps, output } = setup();
		deps.config = {};
		await run(["--version"], deps);
		expect(output).toEqual([`smelp ${version}`]);
	});
});
