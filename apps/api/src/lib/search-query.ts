import { DEFAULTS, type IssuePriority, type IssueType } from "@smelp/db";

export const SEARCH_FLAGS = [
	"open",
	"overdue",
	"blocked",
	"blocking",
	"awaiting-my-approval",
] as const;
type SearchFlag = (typeof SEARCH_FLAGS)[number];

export const SEARCH_HAS = ["attachment", "comment"] as const;
type SearchHas = (typeof SEARCH_HAS)[number];

export const STATE_GROUPS = [
	"backlog",
	"unstarted",
	"started",
	"completed",
	"cancelled",
] as const;
type StateGroup = (typeof STATE_GROUPS)[number];

export const SORT_FIELDS = [
	"priority",
	"due",
	"created",
	"updated",
	"estimate",
	"rank",
] as const;
export type SearchSort = {
	field: (typeof SORT_FIELDS)[number];
	descending: boolean;
};

/** A custom field's value, like field:Customer=Acme. */
export type FieldMatch = { name: string; value: string };

/** A bound on a whole UTC day, like created:>=2026-11-01. */
export type DateBound = { op: Comparison; day: string };

/** A bound on story points, like estimate:>=3, or "none" for no estimate. */
export type EstimateBound = { op: Comparison; points: number } | "none";

type Comparison = "<" | "<=" | "=" | ">=" | ">";

export type SearchFilters = {
	assignee: string[];
	label: string[];
	state: string[];
	type: IssueType[];
	priority: IssuePriority[];
	project: string[];
	cycle: string[];
	module: string[];
	/** Fix release names, or "none". */
	release: string[];
	/** Affects release names, or "none". */
	affects: string[];
	/** Names, emails or "me". */
	reporter: string[];
	/** Names, emails or "me". */
	watcher: string[];
	/** Item keys, or "none". */
	parent: string[];
	/** Resolution names, or "none". */
	resolution: string[];
	created: DateBound[];
	updated: DateBound[];
	due: DateBound[];
	completed: DateBound[];
	estimate: EstimateBound[];
	is: SearchFlag[];
	has: SearchHas[];
	"state-group": StateGroup[];
	field: FieldMatch[];
};

/** One filter as written, like { key: "label", value: "bug" }. */
export type SearchFilter = {
	[K in keyof SearchFilters]: { key: K; value: SearchFilters[K][number] };
}[keyof SearchFilters];

/**
 * What a search's filters ask for. Filters next to each other are an "and",
 * OR between them an "or", parentheses nest, and a minus before a filter or
 * a group is a "not".
 */
export type SearchNode =
	| { kind: "filter"; filter: SearchFilter }
	| { kind: "and"; nodes: SearchNode[] }
	| { kind: "or"; nodes: SearchNode[] }
	| { kind: "not"; node: SearchNode };

export type ParsedSearch = {
	/** The words that aren't filters. They always apply to the whole search. */
	text: string;
	/** The filters, or null when the search has none. */
	where: SearchNode | null;
	/** Every filter the search names without a minus, wherever it stands. */
	filters: SearchFilters;
	/** Every filter the search names with a minus, or inside a minus group. */
	exclude: SearchFilters;
	/** The order a sort: term asks for, or null for the default. */
	sort: SearchSort | null;
	errors: string[];
};

const KEYS = [
	"assignee",
	"label",
	"state",
	"type",
	"priority",
	"project",
	"cycle",
	"module",
	"release",
	"affects",
	"reporter",
	"watcher",
	"parent",
	"resolution",
	"created",
	"updated",
	"due",
	"completed",
	"estimate",
	"is",
	"has",
	"state-group",
	"field",
] as const;
type Key = (typeof KEYS)[number];

const EXAMPLES: Record<Key, string> = {
	assignee: "assignee:me",
	label: "label:bug",
	state: 'state:"In Progress"',
	type: "type:bug",
	priority: "priority:high",
	project: "project:WEB",
	cycle: "cycle:current",
	module: "module:Billing",
	release: 'release:"2.4"',
	affects: 'affects:"2.3"',
	reporter: "reporter:me",
	watcher: "watcher:me",
	parent: "parent:WEB-12",
	resolution: "resolution:Duplicate",
	created: "created:>=2026-11-01",
	updated: "updated:>=-7d",
	due: "due:<=+1w",
	completed: "completed:>=-2w",
	estimate: "estimate:>=3",
	is: "is:overdue",
	has: "has:attachment",
	"state-group": "state-group:started",
	field: "field:Customer=Acme",
};

const SORT_EXAMPLE = "sort:-priority";
const DATE_KEYS = ["created", "updated", "due", "completed"] as const;
const isDateKey = (key: Key): key is (typeof DATE_KEYS)[number] =>
	DATE_KEYS.includes(key as (typeof DATE_KEYS)[number]);

const isKey = (value: string): value is Key => KEYS.includes(value as Key);

const oneOf = <T extends string>(options: readonly T[], value: string) =>
	options.find((option) => option === value.toLowerCase());

export const emptyFilters = (): SearchFilters =>
	Object.fromEntries(KEYS.map((key) => [key, []])) as unknown as SearchFilters;

export function addFilter(into: SearchFilters, { key, value }: SearchFilter) {
	(into[key] as SearchFilter["value"][]).push(value);
}

// A word runs to the next space outside quotes, so state:"In Progress" is one.
const WORDS = /(?:[^\s"]+|"[^"]*"?)+/g;
const COMPARED = /^(<=|>=|<|>|=)?(.*)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// today, or a count of days or weeks before (-) or after (+) it: -7d, +2w.
const RELATIVE_DAY = /^(?:today|([+-])(\d{1,4})([dw]))$/i;
const POINTS = /^\d+(?:\.\d+)?$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const unquote = (value: string) => value.replace(/^"|"$/g, "").trim();

// The name runs to the first = outside quotes, so either side may be quoted:
// field:"Customer tier"=Gold, field:Customer="Acme Corp".
function fieldMatch(raw: string): FieldMatch | null {
	const quotedName = raw.match(/^"([^"]*)"=(.*)$/);
	const [name, value] = quotedName
		? [quotedName[1] ?? "", quotedName[2] ?? ""]
		: [raw.slice(0, raw.indexOf("=")), raw.slice(raw.indexOf("=") + 1)];
	if (!quotedName && !raw.includes("=")) return null;
	const match = { name: name.trim(), value: unquote(value) };
	return match.name && match.value ? match : null;
}

// A relative day counts whole days from `today`, so it names the same
// YYYY-MM-DD as typing that day out would.
function absoluteDay(written: string, today: string): string | null {
	const relative = written.match(RELATIVE_DAY);
	if (relative) {
		const [, sign, count, unit] = relative;
		const days =
			sign === undefined
				? 0
				: Number(count) * (unit?.toLowerCase() === "w" ? 7 : 1);
		const time =
			Date.parse(`${today}T00:00:00Z`) + (sign === "-" ? -days : days) * DAY_MS;
		return new Date(time).toISOString().slice(0, 10);
	}
	if (!DAY.test(written)) return null;
	// Date.parse rolls 2026-02-30 over to March, so the day must read back.
	const time = Date.parse(`${written}T00:00:00Z`);
	if (
		Number.isNaN(time) ||
		new Date(time).toISOString().slice(0, 10) !== written
	)
		return null;
	return written;
}

function dateBound(value: string, today: string): DateBound | null {
	const [, op, written] = value.match(COMPARED) ?? [];
	const day = absoluteDay(written ?? "", today);
	return day ? { op: (op ?? "=") as Comparison, day } : null;
}

function estimateBound(value: string): EstimateBound | null {
	if (value.toLowerCase() === "none") return "none";
	const [, op, written] = value.match(COMPARED) ?? [];
	if (!written || !POINTS.test(written)) return null;
	return { op: (op ?? "=") as Comparison, points: Number(written) };
}

function readSort(raw: string): { sort: SearchSort } | { error: string } {
	const value = unquote(raw).toLowerCase();
	const descending = value.startsWith("-");
	const field = oneOf(SORT_FIELDS, descending ? value.slice(1) : value);
	return field
		? { sort: { field, descending } }
		: {
				error: `sort:${unquote(raw)} isn't one of ${SORT_FIELDS.map((f) => `sort:${f}`).join(", ")}. Put a minus before the field to sort the other way, like ${SORT_EXAMPLE}.`,
			};
}

const GROUP_EXAMPLE = "(type:bug priority:urgent) OR assignee:me";
const UNCLOSED = `Close every ( with a ), like ${GROUP_EXAMPLE}.`;
const UNOPENED = `A ) has no ( before it. Group filters like ${GROUP_EXAMPLE}.`;
const DANGLING_OR = `Put OR between two filters or groups, like ${GROUP_EXAMPLE}. Words to search for apply to the whole search, so they can't take an OR.`;

const SORT_IN_GROUP = `Put sort: outside parentheses, like (type:bug OR type:story) ${SORT_EXAMPLE}. It orders the whole search.`;
const SORT_TWICE = `Sort by one field, like ${SORT_EXAMPLE}.`;
const SORT_NEGATED = `Put the minus after sort:, like ${SORT_EXAMPLE}, to sort the other way.`;

const fieldError = `Write field: as a field's name, = and a value, like ${EXAMPLES.field}, quoting a name or value with spaces, like field:"Customer tier"=Gold.`;

/** Reads one filter's value, or says what's wrong with it. */
function readFilter(
	key: Key,
	raw: string,
	today: string,
): { filter: SearchFilter } | { error: string } {
	if (key === "field") {
		const match = fieldMatch(raw.trim());
		return match ? { filter: { key, value: match } } : { error: fieldError };
	}
	const value = unquote(raw);
	if (value === "")
		return { error: `Give ${key}: a value, like ${EXAMPLES[key]}.` };
	if (isDateKey(key)) {
		const bound = dateBound(value, today);
		return bound
			? { filter: { key, value: bound } }
			: {
					error: `${key}:${value} isn't a day. Write it as YYYY-MM-DD, today, or days or weeks from today like -7d or +2w, optionally after <, <=, > or >=, like ${EXAMPLES[key]}.`,
				};
	}
	if (key === "estimate") {
		const bound = estimateBound(value);
		return bound
			? { filter: { key, value: bound } }
			: {
					error: `estimate:${value} isn't a number of points. Write a number, optionally after <, <=, > or >=, like ${EXAMPLES.estimate}, or estimate:none.`,
				};
	}
	if (
		key === "type" ||
		key === "priority" ||
		key === "is" ||
		key === "has" ||
		key === "state-group"
	) {
		const options =
			key === "type"
				? DEFAULTS.ISSUE_TYPES
				: key === "priority"
					? DEFAULTS.ISSUE_PRIORITIES
					: key === "is"
						? SEARCH_FLAGS
						: key === "has"
							? SEARCH_HAS
							: STATE_GROUPS;
		const option = oneOf<string>(options, value);
		return option
			? ({ filter: { key, value: option } } as { filter: SearchFilter })
			: {
					error: `${key}:${value} isn't one of ${options.map((o) => `${key}:${o}`).join(", ")}.`,
				};
	}
	return { filter: { key, value } };
}

type Token =
	| { kind: "open"; negated: boolean }
	| { kind: "close" }
	| { kind: "or" }
	| { kind: "word"; word: string };

// A ( or -( at the start of a word opens a group and a ) at its end closes
// one, so groups needn't stand apart: (type:bug -(label:a label:b)).
function tokenize(query: string): Token[] {
	const tokens: Token[] = [];
	for (let word of query.match(WORDS) ?? []) {
		for (;;) {
			const opener = word.match(/^-?\(/)?.[0];
			if (!opener) break;
			tokens.push({ kind: "open", negated: opener === "-(" });
			word = word.slice(opener.length);
		}
		const closers = word.match(/\)+$/)?.[0].length ?? 0;
		word = word.slice(0, word.length - closers);
		if (word === "OR") tokens.push({ kind: "or" });
		else if (word !== "") tokens.push({ kind: "word", word });
		for (let i = 0; i < closers; i += 1) tokens.push({ kind: "close" });
	}
	return tokens;
}

// The filter key a word starts with, after an optional minus, or "sort".
function filterKey(word: string): Key | "sort" | null {
	const token = word.startsWith("-") ? word.slice(1) : word;
	const colon = token.indexOf(":");
	const key = token.slice(0, colon).toLowerCase();
	return colon > 0 && (isKey(key) || key === "sort") ? key : null;
}

const allOf = (nodes: SearchNode[]): SearchNode | null =>
	nodes.length === 0
		? null
		: nodes.length === 1
			? (nodes[0] as SearchNode)
			: { kind: "and", nodes };

function collect(
	node: SearchNode,
	negated: boolean,
	into: { filters: SearchFilters; exclude: SearchFilters },
) {
	switch (node.kind) {
		case "filter":
			addFilter(negated ? into.exclude : into.filters, node.filter);
			return;
		case "not":
			collect(node.node, !negated, into);
			return;
		default:
			for (const child of node.nodes) collect(child, negated, into);
	}
}

/**
 * Splits `key:value` filters out of a search into a tree. Words with any other
 * prefix stay in the text, which always applies to the whole search. A value
 * may be quoted to hold spaces. Filters next to each other all apply, OR
 * (uppercase) between them matches either side, and parentheses group, like
 * (type:bug priority:urgent) OR assignee:me. Within one group the same key
 * twice matches either value, like the board's filters, except dates, whose
 * bounds all apply so they can make a range. field: works per field: the same
 * field twice matches either value, and different fields all apply. A minus
 * right before a key, like -label:bug, or before a group, like -(a b), leaves
 * out what it matches. A minus before anything else, like -bug, stays text. A
 * search with no filters is all text, OR and parentheses included.
 *
 * A sort:<field> term, or sort:-<field> for descending, orders the whole
 * result. It isn't a filter, so it can't go inside parentheses, take a minus
 * or an OR, and a search has at most one. Days may be written relative to
 * `today` (the caller's day as YYYY-MM-DD, by default today in UTC): today,
 * -7d or +2w.
 */
export function parseSearchQuery(
	query: string,
	{ today = new Date().toISOString().slice(0, 10) }: { today?: string } = {},
): ParsedSearch {
	const tokens = tokenize(query);
	const filters = emptyFilters();
	const exclude = emptyFilters();
	if (!tokens.some((t) => t.kind === "word" && filterKey(t.word))) {
		return {
			text: query,
			where: null,
			filters,
			exclude,
			sort: null,
			errors: [],
		};
	}

	const errors: string[] = [];
	const text: string[] = [];
	let sort: SearchSort | null = null;
	let depth = 0;
	let at = 0;

	const readSortTerm = (word: string) => {
		if (word.startsWith("-")) return errors.push(SORT_NEGATED);
		if (depth > 0) return errors.push(SORT_IN_GROUP);
		const read = readSort(word.slice(word.indexOf(":") + 1));
		if ("error" in read) return errors.push(read.error);
		if (sort) return errors.push(SORT_TWICE);
		sort = read.sort;
	};

	// A run of filters and groups. `written` counts what was written, valid or
	// not, so an OR next to a mistyped filter isn't called dangling too.
	const parseAll = () => {
		const nodes: SearchNode[] = [];
		let written = 0;
		for (let token = tokens[at]; token; token = tokens[at]) {
			if (token.kind === "or" || token.kind === "close") break;
			at += 1;
			if (token.kind === "open") {
				written += 1;
				depth += 1;
				const inner = parseAny();
				depth -= 1;
				if (tokens[at]?.kind === "close") at += 1;
				else errors.push(UNCLOSED);
				if (!inner) continue;
				// A group stays its own node, so (label:a) label:b needs both labels.
				const group: SearchNode =
					inner.kind === "and" || inner.kind === "or"
						? inner
						: { kind: "and", nodes: [inner] };
				nodes.push(token.negated ? { kind: "not", node: group } : group);
				continue;
			}
			const key = filterKey(token.word);
			if (!key) {
				text.push(token.word);
				continue;
			}
			// A sort isn't a filter, so it leaves an OR beside it dangling.
			if (key === "sort") {
				readSortTerm(token.word);
				continue;
			}
			written += 1;
			const negated = token.word.startsWith("-");
			const body = negated ? token.word.slice(1) : token.word;
			const read = readFilter(key, body.slice(body.indexOf(":") + 1), today);
			if ("error" in read) {
				errors.push(read.error);
				continue;
			}
			const leaf: SearchNode = { kind: "filter", filter: read.filter };
			nodes.push(negated ? { kind: "not", node: leaf } : leaf);
		}
		return { node: allOf(nodes), written };
	};

	const parseAny = (): SearchNode | null => {
		const sides = [parseAll()];
		while (tokens[at]?.kind === "or") {
			at += 1;
			sides.push(parseAll());
		}
		if (sides.length > 1 && sides.some((side) => side.written === 0)) {
			errors.push(DANGLING_OR);
		}
		const nodes = sides.flatMap((side) => (side.node ? [side.node] : []));
		return nodes.length > 1 ? { kind: "or", nodes } : (nodes[0] ?? null);
	};

	const parts: SearchNode[] = [];
	for (;;) {
		const part = parseAny();
		if (part) parts.push(part);
		if (at >= tokens.length) break;
		at += 1;
		errors.push(UNOPENED);
	}
	const where = allOf(parts);
	if (where) collect(where, false, { filters, exclude });

	return {
		text: text.join(" "),
		where,
		filters,
		exclude,
		sort,
		errors: [...new Set(errors)],
	};
}
