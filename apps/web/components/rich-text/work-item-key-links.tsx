import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { useDebounce } from "#/hooks/use-debounce";
import {
	type WorkItemKeyLink,
	workItemKeyLinksQueryOptions,
} from "#/lib/data/issue";

// Keep in sync with RESOLVE_KEYS_LIMIT in apps/api/src/routes/issues.ts.
const MAX_RESOLVED_KEYS = 100;

// Long enough for every editor mounted in one render to report its keys.
const GATHER_MS = 50;

type Links = ReadonlyMap<string, WorkItemKeyLink>;

const SharedKeyLinks = createContext<{
	links: Links;
	register: (keys: string[]) => () => void;
} | null>(null);

// Module level, so useQueries keeps the combined result while no query changes.
const flattenLinks = (results: { data?: WorkItemKeyLink[] }[]) =>
	results.flatMap((result) => result.data ?? []);

const toMap = (links: WorkItemKeyLink[] | undefined): Links =>
	new Map(links?.map((link) => [link.id, link]));

// Resolves the work item keys of every editor inside it together, so a page
// with many comments asks the API once instead of once per comment.
export function WorkItemKeyLinksProvider({
	children,
}: {
	children: ReactNode;
}) {
	const [sources, setSources] = useState<ReadonlySet<string[]>>(new Set());
	const register = useCallback((keys: string[]) => {
		setSources((current) => new Set(current).add(keys));
		return () =>
			setSources((current) => {
				const next = new Set(current);
				next.delete(keys);
				return next;
			});
	}, []);

	const union = useMemo(
		() => [...new Set([...sources].flat())].sort().join(" "),
		[sources],
	);
	const gathered = useDebounce(union, GATHER_MS);
	const chunks = useMemo(() => {
		const keys = gathered ? gathered.split(" ") : [];
		const chunks: string[][] = [];
		for (let i = 0; i < keys.length; i += MAX_RESOLVED_KEYS) {
			chunks.push(keys.slice(i, i + MAX_RESOLVED_KEYS));
		}
		return chunks;
	}, [gathered]);

	const resolved = useQueries({
		queries: chunks.map((keys) => ({
			...workItemKeyLinksQueryOptions({ keys }),
			placeholderData: keepPreviousData,
		})),
		combine: flattenLinks,
	});
	const links = useMemo(() => toMap(resolved), [resolved]);

	const value = useMemo(() => ({ links, register }), [links, register]);
	return (
		<SharedKeyLinks.Provider value={value}>{children}</SharedKeyLinks.Provider>
	);
}

// The links for these keys: from the provider around it, or from the API on its
// own outside one.
export function useWorkItemKeyLinks(keys: string[]): Links {
	const shared = useContext(SharedKeyLinks);
	const own = keys.slice(0, MAX_RESOLVED_KEYS);
	const { data } = useQuery({
		...workItemKeyLinksQueryOptions({ keys: own }),
		enabled: !shared && own.length > 0,
		placeholderData: keepPreviousData,
	});
	useEffect(() => shared?.register(keys), [shared, keys]);
	const ownLinks = useMemo(() => toMap(data), [data]);
	return shared ? shared.links : ownLinks;
}
