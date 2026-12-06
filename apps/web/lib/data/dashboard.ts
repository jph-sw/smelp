import type {
	DashboardGadget,
	DashboardHome,
	DashboardWithGadgets,
} from "@smelp/api";
import {
	queryOptions,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { localDay } from "../due-date";
import { toastError } from "../errors";
import { orpc } from "../orpc";

export type Dashboard = Awaited<
	ReturnType<typeof orpc.dashboards.find>
>[number];
export type { DashboardGadget, DashboardHome, DashboardWithGadgets };

export const dashboardsQueryOptions = ({
	workspaceId,
}: {
	workspaceId: string;
}) =>
	queryOptions({
		queryKey: ["dashboards", workspaceId],
		queryFn: () => orpc.dashboards.find({ workspaceId }),
	});

export const dashboardQueryOptions = ({ id }: { id: string }) =>
	queryOptions({
		queryKey: ["dashboard", id],
		queryFn: () => orpc.dashboards.get({ id }),
	});

export const dashboardHomeQueryOptions = ({
	workspaceId,
}: {
	workspaceId: string;
}) =>
	queryOptions({
		queryKey: ["dashboard-home", workspaceId],
		queryFn: () => orpc.dashboards.home({ workspaceId }),
	});

export type HomeChoice = Parameters<typeof orpc.dashboards.setHome>[0]["home"];

// Keyed by when the gadget last changed, so saving new settings runs it again.
export const gadgetResultQueryOptions = (
	gadget: Pick<DashboardGadget, "id" | "updatedAt">,
) =>
	queryOptions({
		queryKey: ["dashboard-gadget", gadget.id, gadget.updatedAt, localDay()],
		queryFn: () =>
			orpc.dashboards.gadgets.run({ id: gadget.id, today: localDay() }),
		retry: false,
	});

export type GadgetLayout = Pick<DashboardGadget, "id" | "width" | "height">;

export function useDashboardMutations(workspaceId: string) {
	const queryClient = useQueryClient();
	// Sharing, deleting or picking a dashboard can each change what home opens.
	const listChanged = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: ["dashboards", workspaceId] }),
			queryClient.invalidateQueries({
				queryKey: ["dashboard-home", workspaceId],
			}),
		]);
	const create = useMutation({
		mutationFn: (input: { name: string }) =>
			orpc.dashboards.create({ workspaceId, ...input }),
		onError: (e) => toastError(e, "Couldn't create the dashboard."),
		onSettled: listChanged,
	});
	const update = useMutation({
		mutationFn: (input: { id: string; name?: string; shared?: boolean }) =>
			orpc.dashboards.update(input),
		onError: (e) => toastError(e, "Couldn't change the dashboard."),
		onSettled: (_data, _error, input) => {
			listChanged();
			queryClient.invalidateQueries({ queryKey: ["dashboard", input.id] });
		},
	});
	const remove = useMutation({
		mutationFn: (input: { id: string }) => orpc.dashboards.delete(input),
		onError: (e) => toastError(e, "Couldn't delete the dashboard."),
		onSettled: listChanged,
	});
	const duplicate = useMutation({
		mutationFn: (input: { id: string; name?: string }) =>
			orpc.dashboards.duplicate(input),
		onError: (e) => toastError(e, "Couldn't duplicate the dashboard."),
		onSettled: listChanged,
	});
	const setHome = useMutation({
		mutationFn: (home: HomeChoice) =>
			orpc.dashboards.setHome({ workspaceId, home }),
		onSuccess: (home) =>
			queryClient.setQueryData(
				dashboardHomeQueryOptions({ workspaceId }).queryKey,
				home,
			),
		onError: (e) => toastError(e, "Couldn't change your home page."),
	});
	const setWorkspaceHome = useMutation({
		mutationFn: (dashboardId: string | null) =>
			orpc.dashboards.setWorkspaceHome({ workspaceId, dashboardId }),
		onError: (e) => toastError(e, "Couldn't change the workspace's home."),
		onSettled: () =>
			Promise.all([
				listChanged(),
				queryClient.invalidateQueries({ queryKey: ["workspace", workspaceId] }),
			]),
	});
	return { create, update, remove, duplicate, setHome, setWorkspaceHome };
}

export function useGadgetMutations(dashboardId: string) {
	const queryClient = useQueryClient();
	const key = dashboardQueryOptions({ id: dashboardId }).queryKey;
	const onSettled = () => queryClient.invalidateQueries({ queryKey: key });
	const add = useMutation({
		mutationFn: (
			input: Omit<
				Parameters<typeof orpc.dashboards.gadgets.add>[0],
				"dashboardId"
			>,
		) => orpc.dashboards.gadgets.add({ dashboardId, ...input }),
		onError: (e) => toastError(e, "Couldn't add the gadget."),
		onSettled,
	});
	const update = useMutation({
		mutationFn: (input: Parameters<typeof orpc.dashboards.gadgets.update>[0]) =>
			orpc.dashboards.gadgets.update(input),
		onError: (e) => toastError(e, "Couldn't change the gadget."),
		onSettled,
	});
	const remove = useMutation({
		mutationFn: (input: { id: string }) =>
			orpc.dashboards.gadgets.remove(input),
		onError: (e) => toastError(e, "Couldn't remove the gadget."),
		onSettled,
	});
	// Moves and resizes show at once, and go back if the server refuses them.
	const arrange = useMutation({
		mutationFn: (gadgets: GadgetLayout[]) =>
			orpc.dashboards.gadgets.arrange({ dashboardId, gadgets }),
		onMutate: async (gadgets) => {
			await queryClient.cancelQueries({ queryKey: key });
			const before = queryClient.getQueryData(key);
			if (before) {
				const byId = new Map(
					before.gadgets.map((gadget) => [gadget.id, gadget]),
				);
				queryClient.setQueryData(key, {
					...before,
					gadgets: gadgets.flatMap((layout, position) => {
						const gadget = byId.get(layout.id);
						return gadget ? [{ ...gadget, ...layout, position }] : [];
					}),
				});
			}
			return { before };
		},
		onError: (e, _gadgets, context) => {
			if (context?.before) queryClient.setQueryData(key, context.before);
			toastError(e, "Couldn't rearrange the dashboard.");
		},
		onSettled,
	});
	return { add, update, remove, arrange };
}
