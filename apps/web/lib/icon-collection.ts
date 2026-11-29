import type { IconSvgElement } from "@hugeicons/react";
import { useEffect, useState } from "react";

type IconCollection = Record<string, IconSvgElement>;

let collection: IconCollection | null = null;
let loading: Promise<IconCollection> | null = null;

// The full set is about 6 MB, so only the icon picker loads it. An icon shown by name
// loads alone through useIcon.
function loadIconCollection() {
	// The query makes this a separate copy of the package's index. Without it, the
	// icons imported by name elsewhere would pull the whole set into the first load.
	loading ??= import("@hugeicons/core-free-icons?all")
		.then((icons) => {
			collection = icons as unknown as IconCollection;
			return collection;
		})
		.catch((error) => {
			// Lets the next component try again.
			loading = null;
			throw error;
		});
	return loading;
}

export function useIconCollection() {
	const [icons, setIcons] = useState(collection);

	useEffect(() => {
		if (icons) return;
		let isCurrent = true;
		loadIconCollection()
			.then((loaded) => {
				if (isCurrent) setIcons(loaded);
			})
			.catch((error) => console.error(error));
		return () => {
			isCurrent = false;
		};
	}, [icons]);

	return icons;
}

// The icon-files plugin in vite.config.ts writes one file per icon.
async function loadIcon(name: string) {
	const response = await fetch(
		`${import.meta.env.BASE_URL}${__ICON_DIRECTORY__}/${encodeURIComponent(name)}.json`,
	);
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`Icon ${name}: ${response.status}`);
	return (await response.json()) as IconSvgElement;
}

const loaded = new Map<string, IconSvgElement | null>();

// Undefined while loading, null for a name the set doesn't have.
export function useIcon(name: string) {
	const [icon, setIcon] = useState(() => loaded.get(name));

	useEffect(() => {
		setIcon(loaded.get(name));
		if (loaded.has(name)) return;
		let isCurrent = true;
		loadIcon(name)
			.then((result) => {
				loaded.set(name, result);
				if (isCurrent) setIcon(result);
			})
			.catch((error) => console.error(error));
		return () => {
			isCurrent = false;
		};
	}, [name]);

	return icon;
}
