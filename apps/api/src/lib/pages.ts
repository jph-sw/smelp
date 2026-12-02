export type Page<Item, Cursor> = { items: Item[]; next: Cursor | null };

// A query asks for one more row than the page holds, which tells whether
// another page follows.
export function toPage<Row, Cursor>(
	rows: Row[],
	size: number,
	cursorOf: (row: Row) => Cursor,
): Page<Row, Cursor> {
	const items = rows.slice(0, size);
	const last = items.at(-1);
	return {
		items,
		next: rows.length > size && last ? cursorOf(last) : null,
	};
}

// Walks a paged list to its end, one bounded request at a time.
export async function allPages<Input extends object, Item, Cursor>(
	fetchPage: (input: Input & { after?: Cursor }) => Promise<Page<Item, Cursor>>,
	input: Input,
) {
	const items: Item[] = [];
	let after: Cursor | undefined;
	do {
		const page = await fetchPage({ ...input, after });
		items.push(...page.items);
		after = page.next ?? undefined;
	} while (after);
	return items;
}
