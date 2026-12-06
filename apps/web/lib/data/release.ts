import type { ReleaseStatus } from "@smelp/db";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

export type Release = Awaited<ReturnType<typeof orpc.releases.find>>[number];

export const releasesQueryOptions = ({ projectId }: { projectId: string }) =>
	queryOptions({
		queryKey: ["releases", projectId],
		queryFn: () => orpc.releases.find({ projectId }),
	});

export const createRelease = (input: {
	projectId: string;
	name: string;
	description?: string;
	startDate?: string | null;
	releaseDate?: string | null;
}) => orpc.releases.create(input);

export const updateRelease = (input: {
	id: string;
	name?: string;
	description?: string;
	startDate?: string | null;
	releaseDate?: string | null;
	status?: ReleaseStatus;
}) => orpc.releases.update(input);

export const markReleased = (input: { id: string; releaseDate?: string }) =>
	orpc.releases.markReleased(input);

export const reorderReleases = (input: {
	projectId: string;
	releaseIds: string[];
}) => orpc.releases.reorder(input);

export const deleteRelease = (input: { id: string }) =>
	orpc.releases.delete(input);

export const invalidateReleases = (
	queryClient: QueryClient,
	projectId: string,
) => queryClient.invalidateQueries({ queryKey: ["releases", projectId] });

// Days as YYYY-MM-DD compare correctly as strings. A release that has shipped or
// been archived is never late.
export const isReleaseOverdue = (release: Release, today: string) =>
	release.status === "unreleased" &&
	release.releaseDate !== null &&
	release.releaseDate < today;
