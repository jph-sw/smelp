import {
	queryOptions,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import type { BoardSearch } from "../board-filters";
import { toastError } from "../errors";
import { orpc } from "../orpc";

export type SavedView = Awaited<
	ReturnType<typeof orpc.savedViews.find>
>[number];

export const savedViewsQueryOptions = ({
	workspaceId,
}: {
	workspaceId: string;
}) =>
	queryOptions({
		queryKey: ["savedViews", workspaceId],
		queryFn: () => orpc.savedViews.find({ workspaceId }),
	});

// Only what the URL carries goes in, so a view opens the board the same way.
const storedSearch = (search: BoardSearch) =>
	Object.fromEntries(
		Object.entries(search).filter(([, value]) => value !== undefined),
	) as BoardSearch;

export function useSavedViewMutations(workspaceId: string) {
	const queryClient = useQueryClient();
	const onSettled = () =>
		queryClient.invalidateQueries({ queryKey: ["savedViews", workspaceId] });
	const create = useMutation({
		mutationFn: (input: {
			projectId: string;
			name: string;
			shared: boolean;
			search: BoardSearch;
		}) =>
			orpc.savedViews.create({ ...input, search: storedSearch(input.search) }),
		onError: (e) => toastError(e, "Couldn't save the view."),
		onSettled,
	});
	const update = useMutation({
		mutationFn: (input: { id: string; name?: string; shared?: boolean }) =>
			orpc.savedViews.update(input),
		onError: (e) => toastError(e, "Couldn't change the view."),
		onSettled,
	});
	const remove = useMutation({
		mutationFn: (input: { id: string }) => orpc.savedViews.delete(input),
		onError: (e) => toastError(e, "Couldn't delete the view."),
		onSettled,
	});
	return { create, update, remove };
}
