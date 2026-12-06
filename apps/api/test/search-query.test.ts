import { describe, expect, test } from "bun:test";
import { parseSearchQuery, type SearchNode } from "../src/lib/search-query";

describe("parseSearchQuery", () => {
	test("splits filters from the text", () => {
		const parsed = parseSearchQuery(
			'login assignee:me state:"In Progress" page',
		);
		expect(parsed.text).toBe("login page");
		expect(parsed.filters.assignee).toEqual(["me"]);
		expect(parsed.filters.state).toEqual(["In Progress"]);
		expect(parsed.errors).toEqual([]);
	});

	test("keeps text exactly as typed when there are no filters", () => {
		expect(parseSearchQuery("a  b").text).toBe("a  b");
		expect(parseSearchQuery("http://x foo:bar").text).toBe("http://x foo:bar");
	});

	test("reads keys and fixed values in any case", () => {
		const parsed = parseSearchQuery("TYPE:Bug Priority:HIGH is:Overdue");
		expect(parsed.filters).toMatchObject({
			type: ["bug"],
			priority: ["high"],
			is: ["overdue"],
		});
	});

	test("an unclosed quote runs to the end", () => {
		expect(parseSearchQuery('label:"needs review').filters.label).toEqual([
			"needs review",
		]);
	});

	test("reports empty and unknown values", () => {
		expect(parseSearchQuery("label: type:x").errors).toEqual([
			"Give label: a value, like label:bug.",
			"type:x isn't one of type:task, type:bug, type:story, type:epic.",
		]);
	});

	test("a minus before a key excludes it; before anything else it's text", () => {
		const parsed = parseSearchQuery(
			"crash -label:bug -bug -foo:bar cycle:none",
		);
		expect(parsed.text).toBe("crash -bug -foo:bar");
		expect(parsed.exclude.label).toEqual(["bug"]);
		expect(parsed.filters.label).toEqual([]);
		expect(parsed.filters.cycle).toEqual(["none"]);
		expect(parseSearchQuery("-bug").text).toBe("-bug");
	});

	test("reads days with an optional comparison", () => {
		const parsed = parseSearchQuery(
			"created:2026-11-01 created:<=2026-11-30 updated:>2026-01-31",
		);
		expect(parsed.filters.created).toEqual([
			{ op: "=", day: "2026-11-01" },
			{ op: "<=", day: "2026-11-30" },
		]);
		expect(parsed.filters.updated).toEqual([{ op: ">", day: "2026-01-31" }]);
		expect(parseSearchQuery("created:2026-02-30 updated:7d").errors).toEqual([
			"created:2026-02-30 isn't a day. Write it as YYYY-MM-DD, optionally after <, <=, > or >=, like created:>=2026-11-01.",
			"updated:7d isn't a day. Write it as YYYY-MM-DD, optionally after <, <=, > or >=, like updated:<2026-11-01.",
		]);
	});
});

describe("parseSearchQuery field:", () => {
	test("splits a field's name from its value, either side quoted", () => {
		const parsed = parseSearchQuery(
			'login field:Customer=Acme field:"Customer tier"=Gold -field:Owner="Ana Lee" field:"A b"="c d"',
		);
		expect(parsed.text).toBe("login");
		expect(parsed.filters.field).toEqual([
			{ name: "Customer", value: "Acme" },
			{ name: "Customer tier", value: "Gold" },
			{ name: "A b", value: "c d" },
		]);
		expect(parsed.exclude.field).toEqual([{ name: "Owner", value: "Ana Lee" }]);
		expect(parsed.errors).toEqual([]);
	});

	test("keeps an = inside the value", () => {
		expect(parseSearchQuery("field:Formula=a=b").filters.field).toEqual([
			{ name: "Formula", value: "a=b" },
		]);
	});

	test("reports a field without a name or value", () => {
		for (const query of ["field:Customer", "field:=Acme", "field:Customer="]) {
			expect(parseSearchQuery(query).errors).toHaveLength(1);
		}
	});
});

describe("release filters", () => {
	test("reads release: and affects:, quoted or not, and their minus forms", () => {
		const parsed = parseSearchQuery(
			'crash release:"2.4" release:none affects:2.3 -affects:2.2',
		);
		expect(parsed.text).toBe("crash");
		expect(parsed.filters.release).toEqual(["2.4", "none"]);
		expect(parsed.filters.affects).toEqual(["2.3"]);
		expect(parsed.exclude.affects).toEqual(["2.2"]);
		expect(parseSearchQuery("release:").errors).toEqual([
			'Give release: a value, like release:"2.4".',
		]);
	});
});

describe("parseSearchQuery OR and groups", () => {
	const bug: SearchNode = {
		kind: "filter",
		filter: { key: "type", value: "bug" },
	};
	const urgent: SearchNode = {
		kind: "filter",
		filter: { key: "priority", value: "urgent" },
	};
	const me: SearchNode = {
		kind: "filter",
		filter: { key: "assignee", value: "me" },
	};

	test("filters side by side are an and, a lone one is itself", () => {
		expect(parseSearchQuery("type:bug").where).toEqual(bug);
		expect(parseSearchQuery("type:bug priority:urgent").where).toEqual({
			kind: "and",
			nodes: [bug, urgent],
		});
		expect(parseSearchQuery("crash").where).toBeNull();
	});

	test("OR binds looser than side by side", () => {
		const parsed = parseSearchQuery(
			"crash type:bug priority:urgent OR assignee:me",
		);
		expect(parsed.where).toEqual({
			kind: "or",
			nodes: [{ kind: "and", nodes: [bug, urgent] }, me],
		});
		expect(parsed.text).toBe("crash");
		expect(parsed.errors).toEqual([]);
	});

	test("parentheses group and nest, attached to words or standing alone", () => {
		expect(
			parseSearchQuery("type:bug (priority:urgent OR ( assignee:me ))").where,
		).toEqual({
			kind: "and",
			nodes: [
				bug,
				{ kind: "or", nodes: [urgent, { kind: "and", nodes: [me] }] },
			],
		});
	});

	test("a minus before a group negates it, and its filters count as excluded", () => {
		const parsed = parseSearchQuery(
			"-(type:bug OR -assignee:me) priority:urgent",
		);
		expect(parsed.where).toEqual({
			kind: "and",
			nodes: [
				{
					kind: "not",
					node: { kind: "or", nodes: [bug, { kind: "not", node: me }] },
				},
				urgent,
			],
		});
		expect(parsed.exclude.type).toEqual(["bug"]);
		expect(parsed.filters.assignee).toEqual(["me"]);
		expect(parsed.filters.priority).toEqual(["urgent"]);
	});

	test("lowercase or and a search without filters stay text", () => {
		expect(parseSearchQuery("type:bug or crash").text).toBe("or crash");
		expect(parseSearchQuery("cats OR (dogs").text).toBe("cats OR (dogs");
		expect(parseSearchQuery("cats OR (dogs").where).toBeNull();
	});

	test("reports unbalanced parentheses and a dangling OR, once each", () => {
		expect(parseSearchQuery("(type:bug").errors).toEqual([
			"Close every ( with a ), like (type:bug priority:urgent) OR assignee:me.",
		]);
		expect(parseSearchQuery("type:bug) priority:low)").errors).toEqual([
			"A ) has no ( before it. Group filters like (type:bug priority:urgent) OR assignee:me.",
		]);
		for (const query of [
			"type:bug OR",
			"OR type:bug",
			"type:bug OR OR assignee:me",
			"crash OR type:bug",
			"(OR type:bug)",
		]) {
			expect(parseSearchQuery(query).errors).toEqual([
				"Put OR between two filters or groups, like (type:bug priority:urgent) OR assignee:me. Words to search for apply to the whole search, so they can't take an OR.",
			]);
		}
	});

	test("an OR next to a mistyped filter reports only the filter", () => {
		expect(parseSearchQuery("type:x OR assignee:me").errors).toEqual([
			"type:x isn't one of type:task, type:bug, type:story, type:epic.",
		]);
	});

	test("a quoted value keeps its parenthesis", () => {
		expect(parseSearchQuery('(label:"a)")').filters.label).toEqual(["a)"]);
	});
});
