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
			type: ["Bug"],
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
		expect(parseSearchQuery("label: priority:x").errors).toEqual([
			"Give label: a value, like label:bug.",
			"priority:x isn't one of priority:none, priority:low, priority:medium, priority:high, priority:urgent.",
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
			"created:2026-02-30 isn't a day. Write it as YYYY-MM-DD, today, or days or weeks from today like -7d or +2w, optionally after <, <=, > or >=, like created:>=2026-11-01.",
			"updated:7d isn't a day. Write it as YYYY-MM-DD, today, or days or weeks from today like -7d or +2w, optionally after <, <=, > or >=, like updated:>=-7d.",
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
		expect(parseSearchQuery("priority:x OR assignee:me").errors).toEqual([
			"priority:x isn't one of priority:none, priority:low, priority:medium, priority:high, priority:urgent.",
		]);
	});

	test("a quoted value keeps its parenthesis", () => {
		expect(parseSearchQuery('(label:"a)")').filters.label).toEqual(["a)"]);
	});
});

describe("parseSearchQuery more filters", () => {
	// Relative days count from the caller's day, passed in, never the clock.
	const today = "2026-12-31";
	const parse = (query: string) => parseSearchQuery(query, { today });

	test("reporter: and watcher: take me or a name", () => {
		const parsed = parse('reporter:me watcher:"Ada Lovelace" -watcher:me');
		expect(parsed.filters.reporter).toEqual(["me"]);
		expect(parsed.filters.watcher).toEqual(["Ada Lovelace"]);
		expect(parsed.exclude.watcher).toEqual(["me"]);
		expect(parsed.errors).toEqual([]);
	});

	test("parent: takes a key or none", () => {
		const parsed = parse("parent:WEB-12 parent:none");
		expect(parsed.filters.parent).toEqual(["WEB-12", "none"]);
		expect(parse("parent:").errors).toEqual([
			"Give parent: a value, like parent:WEB-12.",
		]);
	});

	test("due: and completed: read days like created:", () => {
		const parsed = parse("due:<=2026-12-24 completed:2026-11-01");
		expect(parsed.filters.due).toEqual([{ op: "<=", day: "2026-12-24" }]);
		expect(parsed.filters.completed).toEqual([{ op: "=", day: "2026-11-01" }]);
		expect(parse("due:soon").errors).toEqual([
			"due:soon isn't a day. Write it as YYYY-MM-DD, today, or days or weeks from today like -7d or +2w, optionally after <, <=, > or >=, like due:<=+1w.",
		]);
	});

	test("relative days count whole UTC days from today, across months and years", () => {
		const parsed = parse(
			"updated:>=-7d due:<=+1w created:today completed:>+2W due:>-0d",
		);
		expect(parsed.filters.updated).toEqual([{ op: ">=", day: "2026-12-24" }]);
		expect(parsed.filters.due).toEqual([
			{ op: "<=", day: "2027-01-07" },
			{ op: ">", day: "2026-12-31" },
		]);
		expect(parsed.filters.created).toEqual([{ op: "=", day: "2026-12-31" }]);
		expect(parsed.filters.completed).toEqual([{ op: ">", day: "2027-01-14" }]);
		expect(
			parseSearchQuery("due:-1d", { today: "2028-03-01" }).filters.due,
		).toEqual([{ op: "=", day: "2028-02-29" }]);
		for (const query of ["due:7d", "due:+1m", "due:-d", "due:yesterday"]) {
			expect(parse(query).errors).toHaveLength(1);
		}
	});

	test("estimate: takes a number bound or none", () => {
		const parsed = parse("estimate:>=3 estimate:<8.5 estimate:2 estimate:None");
		expect(parsed.filters.estimate).toEqual([
			{ op: ">=", points: 3 },
			{ op: "<", points: 8.5 },
			{ op: "=", points: 2 },
			"none",
		]);
		expect(parse("estimate:big estimate:>-1").errors).toEqual([
			"estimate:big isn't a number of points. Write a number, optionally after <, <=, > or >=, like estimate:>=3, or estimate:none.",
			"estimate:>-1 isn't a number of points. Write a number, optionally after <, <=, > or >=, like estimate:>=3, or estimate:none.",
		]);
	});

	test("has: takes attachment or comment", () => {
		expect(parse("has:attachment -has:Comment").filters.has).toEqual([
			"attachment",
		]);
		expect(parse("has:attachment -has:Comment").exclude.has).toEqual([
			"comment",
		]);
		expect(parse("has:link").errors).toEqual([
			"has:link isn't one of has:attachment, has:comment.",
		]);
	});

	test("is: takes blocked and blocking", () => {
		expect(parse("is:blocked is:Blocking").filters.is).toEqual([
			"blocked",
			"blocking",
		]);
		expect(parse("is:done").errors).toEqual([
			"is:done isn't one of is:open, is:overdue, is:blocked, is:blocking, is:awaiting-my-approval.",
		]);
	});

	test("is: takes awaiting-my-approval", () => {
		expect(parse("is:Awaiting-My-Approval").filters.is).toEqual([
			"awaiting-my-approval",
		]);
	});

	test("state-group: takes one of the five groups", () => {
		expect(
			parse("state-group:started State-Group:BACKLOG").filters["state-group"],
		).toEqual(["started", "backlog"]);
		expect(parse("state-group:done").errors).toEqual([
			"state-group:done isn't one of state-group:backlog, state-group:unstarted, state-group:started, state-group:completed, state-group:cancelled.",
		]);
	});
});

describe("parseSearchQuery sort:", () => {
	test("reads a field, a minus for descending, wherever it stands at the top", () => {
		expect(parseSearchQuery("crash sort:-Priority type:bug").sort).toEqual({
			field: "priority",
			descending: true,
		});
		const parsed = parseSearchQuery("sort:due watcher:me");
		expect(parsed.sort).toEqual({ field: "due", descending: false });
		expect(parsed.where).toEqual({
			kind: "filter",
			filter: { key: "watcher", value: "me" },
		});
		expect(parseSearchQuery("type:bug").sort).toBeNull();
	});

	test("a sort alone has no filters and no text", () => {
		const parsed = parseSearchQuery("sort:rank");
		expect(parsed).toMatchObject({
			text: "",
			where: null,
			sort: { field: "rank", descending: false },
			errors: [],
		});
	});

	test("the ticket's search", () => {
		const parsed = parseSearchQuery("watcher:me due:<=+1w sort:-priority", {
			today: "2026-12-06",
		});
		expect(parsed.where).toEqual({
			kind: "and",
			nodes: [
				{ kind: "filter", filter: { key: "watcher", value: "me" } },
				{
					kind: "filter",
					filter: { key: "due", value: { op: "<=", day: "2026-12-13" } },
				},
			],
		});
		expect(parsed.sort).toEqual({ field: "priority", descending: true });
		expect(parsed.errors).toEqual([]);
	});

	test("reports an unknown field, two sorts, a sort in a group and a minus sort", () => {
		expect(parseSearchQuery("sort:title").errors).toEqual([
			"sort:title isn't one of sort:priority, sort:due, sort:created, sort:updated, sort:estimate, sort:rank. Put a minus before the field to sort the other way, like sort:-priority.",
		]);
		expect(parseSearchQuery("sort:due type:bug sort:-due").errors).toEqual([
			"Sort by one field, like sort:-priority.",
		]);
		expect(parseSearchQuery("(type:bug sort:due)").errors).toEqual([
			"Put sort: outside parentheses, like (type:bug OR type:story) sort:-priority. It orders the whole search.",
		]);
		expect(parseSearchQuery("-sort:due").errors).toEqual([
			"Put the minus after sort:, like sort:-priority, to sort the other way.",
		]);
	});

	test("a sort can't stand beside an OR", () => {
		expect(parseSearchQuery("type:bug OR sort:due").errors).toEqual([
			"Put OR between two filters or groups, like (type:bug priority:urgent) OR assignee:me. Words to search for apply to the whole search, so they can't take an OR.",
		]);
	});
});
