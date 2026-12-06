import { describe, expect, test } from "bun:test";
import { searchTokenSuggestions } from "./search-tokens";

const sources = {
	members: ["Ada Lovelace", "grace"],
	projects: ["WEB", "API"],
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
		expect(tokens("type:B")).toEqual(["type:bug"]);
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
		expect(tokens("created:")).toEqual([]);
		expect(searchTokenSuggestions("crash -is:o", sources)).toEqual([
			{ token: "-is:open", text: "crash -is:open " },
			{ token: "-is:overdue", text: "crash -is:overdue " },
		]);
		expect(searchTokenSuggestions("-mo", sources)).toEqual([
			{ token: "-module:", text: "-module:" },
		]);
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
