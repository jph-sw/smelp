type Fields = Record<string, unknown>;

/** The fields one optimistic change set, and what they held before it. */
export type Patch = { before: Fields; after: Fields };

const same = (a: unknown, b: unknown) =>
	Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

export function applyPatch<T extends object>(
	item: T,
	changes: object,
): { item: T; patch: Patch } {
	const after = changes as Fields;
	const current = item as Fields;
	const before = Object.fromEntries(
		Object.keys(after).map((field) => [field, current[field]]),
	);
	return { item: { ...item, ...after }, patch: { before, after } };
}

/**
 * Undoes a failed change. A field something else changed since keeps that newer
 * value, so one failure doesn't undo another change that was saved.
 */
export function revertPatch<T extends object>(
	item: T,
	{ before, after }: Patch,
) {
	const current = item as Fields;
	const restored = Object.fromEntries(
		Object.keys(after)
			.filter((field) => same(current[field], after[field]))
			.map((field) => [field, before[field]]),
	);
	return { ...item, ...restored };
}

type Item = { id: string };

export function applyPatchTo<T extends Item>(
	items: readonly T[],
	id: string,
	changes: object,
): { items: T[]; patch: Patch | undefined } {
	let patch: Patch | undefined;
	const next = items.map((item) => {
		if (item.id !== id) return item;
		const patched = applyPatch(item, changes);
		patch = patched.patch;
		return patched.item;
	});
	return { items: next, patch };
}

export const revertPatchIn = <T extends Item>(
	items: readonly T[],
	id: string,
	patch: Patch,
) => items.map((item) => (item.id === id ? revertPatch(item, patch) : item));
