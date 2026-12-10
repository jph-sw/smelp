import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

/** A project's resolutions, in its order. The first is the default. */
export const resolutionsQueryOptions = ({ projectId }: { projectId: string }) =>
	queryOptions({
		queryKey: ["resolutions", projectId],
		queryFn: () => orpc.resolutions.find({ projectId }),
	});

export const createResolution = (input: { projectId: string; name: string }) =>
	orpc.resolutions.create(input);

export const updateResolution = (input: { id: string; name: string }) =>
	orpc.resolutions.update(input);

export const deleteResolution = (input: {
	id: string;
	moveToResolutionId: string;
}) => orpc.resolutions.delete(input);

export const reorderResolutions = (input: {
	projectId: string;
	resolutionIds: string[];
}) => orpc.resolutions.reorder(input);

/** Whether a state's items are closed, and so carry a resolution. */
export const isClosedGroup = (group: string | undefined) =>
	group === "completed" || group === "cancelled";
