import {
	queryOptions,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { toastError } from "../errors";
import { orpc } from "../orpc";

export type IntakeReport = Awaited<ReturnType<typeof orpc.intake.find>>[number];

export const intakeReportsQueryOptions = ({
	projectId,
}: {
	projectId: string;
}) =>
	queryOptions({
		queryKey: ["intake", projectId],
		queryFn: () => orpc.intake.find({ projectId }),
	});

// A visitor's form needs a token from when it opened. Fetched afresh on each open.
export const reportFormQueryOptions = ({ projectId }: { projectId: string }) =>
	queryOptions({
		queryKey: ["intake-form", projectId],
		queryFn: () => orpc.intake.open({ projectId }),
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 0,
	});

export function useSubmitReport(projectId: string) {
	return useMutation({
		mutationFn: (input: {
			title: string;
			description: string;
			formToken?: string;
			website?: string;
		}) => orpc.intake.submit({ projectId, ...input }),
		onError: (e) => toastError(e, "Couldn't send the report."),
	});
}

export function useTriageMutations(projectId: string) {
	const queryClient = useQueryClient();
	const onSettled = () =>
		queryClient.invalidateQueries({ queryKey: ["intake", projectId] });
	const accept = useMutation({
		mutationFn: (id: string) => orpc.intake.accept({ id }),
		onError: (e) => toastError(e, "Couldn't accept the report."),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: ["issues", projectId] }),
		onSettled,
	});
	const decline = useMutation({
		mutationFn: (id: string) => orpc.intake.decline({ id }),
		onError: (e) => toastError(e, "Couldn't decline the report."),
		onSettled,
	});
	return { accept, decline };
}
