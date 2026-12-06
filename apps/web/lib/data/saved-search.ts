import {
	queryOptions,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { toastError } from "../errors";
import { orpc } from "../orpc";

export type SavedSearch = Awaited<
	ReturnType<typeof orpc.savedSearches.find>
>[number];

export const savedSearchesQueryOptions = ({
	workspaceId,
}: {
	workspaceId: string;
}) =>
	queryOptions({
		queryKey: ["savedSearches", workspaceId],
		queryFn: () => orpc.savedSearches.find({ workspaceId }),
	});

export function useSavedSearchMutations(workspaceId: string) {
	const queryClient = useQueryClient();
	const onSettled = () =>
		queryClient.invalidateQueries({ queryKey: ["savedSearches", workspaceId] });
	const create = useMutation({
		mutationFn: (input: { name: string; query: string; shared: boolean }) =>
			orpc.savedSearches.create({ workspaceId, ...input }),
		onError: (e) => toastError(e, "Couldn't save the search."),
		onSettled,
	});
	const update = useMutation({
		mutationFn: (input: { id: string; name?: string; shared?: boolean }) =>
			orpc.savedSearches.update(input),
		onError: (e) => toastError(e, "Couldn't change the search."),
		onSettled,
	});
	const remove = useMutation({
		mutationFn: (input: { id: string }) => orpc.savedSearches.delete(input),
		onError: (e) => toastError(e, "Couldn't delete the search."),
		onSettled,
	});
	return { create, update, remove };
}
