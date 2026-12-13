import { describe, expect, test } from "bun:test";
import { searchTokenSuggestions, searchTokens } from "./search-tokens";

const sources = {
	members: ["Ada Lovelace", "grace"],
	projects: ["WEB", "API"],
	types: ["Task", "Bug", "Story", "Epic"],
};
const tokens = (text: string) =>
	searchTokenSuggestions(text, sources).map((s) => s.token);

describe("searchTokenSuggestions", () => {
	test("suggests keys once two letters are typed", () => {
		expect(tokens("login as")).toEqual(["assignee:"]);
		expect(tokens("pr")).toEqual(["priority:", "project:"]);
		expect(tokens("a")).toEqual([]);
		expect(tokens("login ")).toEqual([]);
	});

	test("suggests values after the colon, quoting names with spaces", () => {
		expect(tokens("assignee:")).toEqual([
			"assignee:me",
			"assignee:none",
			'assignee:"Ada Lovelace"',
			"assignee:grace",
		]);
		expect(tokens('assignee:"ad')).toEqual(['assignee:"Ada Lovelace"']);
		expect(tokens("is:o")).toEqual(["is:open", "is:overdue"]);
		expect(tokens("type:B")).toEqual(["type:Bug"]);
		expect(tokens("project:w")).toEqual(["project:WEB"]);
	});

	test("completes the last word and leaves a space after a value", () => {
		expect(searchTokenSuggestions("crash is:ov", sources)).toEqual([
			{ token: "is:overdue", text: "crash is:overdue " },
		]);
		expect(searchTokenSuggestions("crash ty", sources)).toEqual([
			{ token: "type:", text: "crash type:" },
		]);
	});

	test("suggests nothing for a finished token or a key it can't list", () => {
		expect(tokens("is:open")).toEqual([]);
		expect(tokens("label:a")).toEqual([]);
		expect(tokens("foo:bar")).toEqual([]);
	});

	test("suggests cycle and module values, and keeps a leading minus", () => {
		expect(tokens("cy")).toEqual(["cycle:"]);
		expect(tokens("cycle:")).toEqual(["cycle:current", "cycle:none"]);
		expect(tokens("module:")).toEqual(["module:none"]);
		expect(tokens("release:")).toEqual(["release:none"]);
		expect(tokens("affects:")).toEqual(["affects:none"]);
		expect(tokens("created:")).toEqual(["created:today"]);
		expect(searchTokenSuggestions("crash -is:o", sources)).toEqual([
			{ token: "-is:open", text: "crash -is:open " },
			{ token: "-is:overdue", text: "crash -is:overdue " },
		]);
		expect(searchTokenSuggestions("-mo", sources)).toEqual([
			{ token: "-module:", text: "-module:" },
		]);
	});
});

describe("searchTokenSuggestions for people, flags and sort", () => {
	test("suggests the new keys", () => {
		expect(tokens("st")).toEqual(["state:", "state-group:"]);
		expect(tokens("wa")).toEqual(["watcher:"]);
		expect(tokens("so")).toEqual(["sort:"]);
		expect(tokens("constructor:")).toEqual([]);
	});

	test("suggests me and members for reporter and watcher", () => {
		expect(tokens("watcher:")).toEqual([
			"watcher:me",
			'watcher:"Ada Lovelace"',
			"watcher:grace",
		]);
		expect(tokens("reporter:g")).toEqual(["reporter:grace"]);
	});

	test("suggests flags, state groups, none and today", () => {
		expect(tokens("is:b")).toEqual(["is:blocked", "is:blocking"]);
		expect(tokens("has:")).toEqual(["has:attachment", "has:comment"]);
		expect(tokens("state-group:c")).toEqual([
			"state-group:completed",
			"state-group:cancelled",
		]);
		expect(tokens("estimate:")).toEqual(["estimate:none"]);
		expect(tokens("due:t")).toEqual(["due:today"]);
	});

	test("suggests sort fields either way", () => {
		expect(tokens("sort:p")).toEqual(["sort:priority"]);
		expect(tokens("sort:-p")).toEqual(["sort:-priority"]);
	});
});

describe("searchTokenSuggestions field:", () => {
	test("suggests the key, and leaves the field's name to be typed", () => {
		expect(tokens("fi")).toEqual(["field:"]);
		expect(tokens("-fie")).toEqual(["-field:"]);
		expect(tokens("field:")).toEqual([]);
	});

	test("keeps opening parentheses and a minus group in front of the word", () => {
		expect(searchTokenSuggestions("type:bug OR (ty", sources)).toEqual([
			{ token: "(type:", text: "type:bug OR (type:" },
		]);
		expect(searchTokenSuggestions("-(is:o", sources)).toEqual([
			{ token: "-(is:open", text: "-(is:open " },
			{ token: "-(is:overdue", text: "-(is:overdue " },
		]);
		expect(tokens("((-pri")).toEqual(["((-priority:"]);
		expect(tokens("type:bug OR")).toEqual([]);
	});
});

describe("searchTokens", () => {
	test("marks known filters, unknown ones, OR and plain words", () => {
		expect(
			searchTokens('type:bug -label:"needs info" OR (colour:red login'),
		).toEqual([
			{ text: "type:bug", kind: "filter" },
			{ text: '-label:"needs info"', kind: "filter" },
			{ text: "OR", kind: "operator" },
			{ text: "(colour:red", kind: "unknown" },
			{ text: "login", kind: "text" },
		]);
		expect(searchTokens("  ")).toEqual([]);
	});
});
