import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

export type GithubConnection = Awaited<
	ReturnType<typeof orpc.githubRepo.list>
>[number];

export const githubReposQueryOptions = ({ projectId }: { projectId: string }) =>
	queryOptions({
		queryKey: ["github-repos", projectId],
		queryFn: () => orpc.githubRepo.list({ projectId }),
	});

export const githubRefsQueryOptions = ({ issueId }: { issueId: string }) =>
	queryOptions({
		queryKey: ["github-refs", issueId],
		queryFn: () => orpc.githubRefs.find({ issueId }),
	});

export const connectGithubRepo = (
	input: Parameters<typeof orpc.githubRepo.connect>[0],
) => orpc.githubRepo.connect(input);

export const regenerateGithubSecret = (input: { connectionId: string }) =>
	orpc.githubRepo.regenerateSecret(input);

export const disconnectGithubRepo = (input: { connectionId: string }) =>
	orpc.githubRepo.disconnect(input);

export const updateGithubStateRules = (input: {
	connectionId: string;
	openedStateId: string | null;
	mergedStateId: string | null;
}) => orpc.githubRepo.updateStateRules(input);
