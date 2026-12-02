// Keep in sync with apps/api/src/lib/pages.ts.
export type Page<Item, Cursor> = { items: Item[]; next: Cursor | null };

// The board, cycle planning and drag ranking need every item, and the comment
// timeline needs every comment, so they walk the pages to the end. Each
// request stays bounded.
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
