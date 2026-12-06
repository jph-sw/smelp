import { DEFAULTS, type IssuePriority, type IssueType } from "@smelp/db";

export const SEARCH_FLAGS = ["open", "overdue"] as const;
type SearchFlag = (typeof SEARCH_FLAGS)[number];

/** A custom field's value, like field:Customer=Acme. */
export type FieldMatch = { name: string; value: string };

/** A bound on a whole UTC day, like created:>=2026-11-01. */
export type DateBound = { op: "<" | "<=" | "=" | ">=" | ">"; day: string };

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
	created: DateBound[];
	updated: DateBound[];
	is: SearchFlag[];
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
	"created",
	"updated",
	"is",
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
	created: "created:>=2026-11-01",
	updated: "updated:<2026-11-01",
	is: "is:overdue",
	field: "field:Customer=Acme",
};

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
const DATE_BOUND = /^(<=|>=|<|>|=)?(\d{4}-\d{2}-\d{2})$/;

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

function dateBound(value: string): DateBound | null {
	const found = value.match(DATE_BOUND);
	const day = found?.[2];
	if (!day) return null;
	// Date.parse rolls 2026-02-30 over to March, so the day must read back.
	const time = Date.parse(`${day}T00:00:00Z`);
	if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== day)
		return null;
	return { op: (found[1] ?? "=") as DateBound["op"], day };
}

const GROUP_EXAMPLE = "(type:bug priority:urgent) OR assignee:me";
const UNCLOSED = `Close every ( with a ), like ${GROUP_EXAMPLE}.`;
const UNOPENED = `A ) has no ( before it. Group filters like ${GROUP_EXAMPLE}.`;
const DANGLING_OR = `Put OR between two filters or groups, like ${GROUP_EXAMPLE}. Words to search for apply to the whole search, so they can't take an OR.`;

const fieldError = `Write field: as a field's name, = and a value, like ${EXAMPLES.field}, quoting a name or value with spaces, like field:"Customer tier"=Gold.`;

/** Reads one filter's value, or says what's wrong with it. */
function readFilter(
	key: Key,
	raw: string,
): { filter: SearchFilter } | { error: string } {
	if (key === "field") {
		const match = fieldMatch(raw.trim());
		return match ? { filter: { key, value: match } } : { error: fieldError };
	}
	const value = unquote(raw);
	if (value === "")
		return { error: `Give ${key}: a value, like ${EXAMPLES[key]}.` };
	if (key === "created" || key === "updated") {
		const bound = dateBound(value);
		return bound
			? { filter: { key, value: bound } }
			: {
					error: `${key}:${value} isn't a day. Write it as YYYY-MM-DD, optionally after <, <=, > or >=, like ${EXAMPLES[key]}.`,
				};
	}
	if (key === "type" || key === "priority" || key === "is") {
		const options =
			key === "type"
				? DEFAULTS.ISSUE_TYPES
				: key === "priority"
					? DEFAULTS.ISSUE_PRIORITIES
					: SEARCH_FLAGS;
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

// The filter key a word starts with, after an optional minus.
function filterKey(word: string): Key | null {
	const token = word.startsWith("-") ? word.slice(1) : word;
	const colon = token.indexOf(":");
	const key = token.slice(0, colon).toLowerCase();
	return colon > 0 && isKey(key) ? key : null;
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
 */
export function parseSearchQuery(query: string): ParsedSearch {
	const tokens = tokenize(query);
	const filters = emptyFilters();
	const exclude = emptyFilters();
	if (!tokens.some((t) => t.kind === "word" && filterKey(t.word))) {
		return { text: query, where: null, filters, exclude, errors: [] };
	}

	const errors: string[] = [];
	const text: string[] = [];
	let at = 0;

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
				const inner = parseAny();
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
			written += 1;
			const negated = token.word.startsWith("-");
			const body = negated ? token.word.slice(1) : token.word;
			const read = readFilter(key, body.slice(body.indexOf(":") + 1));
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
		errors: [...new Set(errors)],
	};
}
