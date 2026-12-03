import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ConfirmButton } from "#/components/confirm-button";
import { CopyLink } from "#/components/copy-link";
import { ArchivedBanner } from "#/components/project/archived-banner";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { usePageTitle } from "#/hooks/use-page-title";
import {
	connectGithubRepo,
	disconnectGithubRepo,
	type GithubConnection,
	githubReposQueryOptions,
	regenerateGithubSecret,
	updateGithubStateRules,
} from "#/lib/data/github";
import {
	ensureProjectAccessData,
	useProjectAccess,
} from "#/lib/data/project-members";
import { statesQueryOptions } from "#/lib/data/state";
import { toastError } from "#/lib/errors";

export const Route = createFileRoute(
	"/(workspace)/$id/settings/projects/$projectId/github",
)({
	component: RouteComponent,
	loader: async ({
		context: { queryClient, viewer },
		params: { projectId },
	}) => {
		const repos = () =>
			queryClient.ensureQueryData(githubReposQueryOptions({ projectId }));
		// Only project admins can read the connections. An instance admin always
		// is one, so theirs loads alongside; anyone else's role comes first.
		if (viewer.mode === "instanceAdmin") {
			await Promise.all([
				ensureProjectAccessData(queryClient, projectId),
				repos(),
				queryClient.ensureQueryData(statesQueryOptions({ projectId })),
			]);
			return;
		}
		const [, members] = await ensureProjectAccessData(queryClient, projectId);
		const role = members.find(
			(member) => member.userId === viewer.user?.id,
		)?.role;
		if (role === "admin") {
			await Promise.all([
				repos(),
				queryClient.ensureQueryData(statesQueryOptions({ projectId })),
			]);
		}
	},
});

function RouteComponent() {
	usePageTitle("GitHub");
	const { projectId } = Route.useParams();
	const { canManage, isArchived } = useProjectAccess(projectId);

	if (!canManage) {
		return (
			<p className="text-sm text-muted-foreground">
				Only project admins can connect GitHub.
			</p>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			<div className="space-y-1">
				<h1 className="text-lg font-medium">GitHub</h1>
				<p className="text-sm text-muted-foreground">
					Branches, commits and pull requests that mention a work item, like{" "}
					{projectId}-1, show on that item.
				</p>
			</div>
			{isArchived && <ArchivedBanner />}
			<GithubConnections projectId={projectId} readOnly={isArchived} />
		</div>
	);
}

function GithubConnections({
	projectId,
	readOnly,
}: {
	projectId: string;
	readOnly: boolean;
}) {
	const queryClient = useQueryClient();
	const options = githubReposQueryOptions({ projectId });
	const { data: connections } = useSuspenseQuery(options);
	// Only connecting and regenerating return the secret, so it shows until the
	// page is left and is never read back.
	const [secret, setSecret] = useState<{
		connectionId: string;
		secret: string;
	} | null>(null);
	const [repo, setRepo] = useState("");

	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: options.queryKey });
	const showSecret = async (result: { id: string; secret: string }) => {
		setSecret({ connectionId: result.id, secret: result.secret });
		await refresh();
	};

	const connect = useMutation({
		mutationFn: connectGithubRepo,
		onSuccess: async (result) => {
			setRepo("");
			await showSecret(result);
		},
		onError: (e) => toastError(e, "Couldn't connect the repository."),
	});
	const regenerate = useMutation({
		mutationFn: regenerateGithubSecret,
		onSuccess: showSecret,
		onError: (e) => toastError(e, "Couldn't make a new secret."),
	});
	const disconnect = useMutation({
		mutationFn: disconnectGithubRepo,
		onSuccess: async ({ connectionId }) => {
			if (secret?.connectionId === connectionId) setSecret(null);
			await refresh();
		},
		onError: (e) => toastError(e, "Couldn't disconnect the repository."),
	});

	return (
		<div className="flex flex-col gap-6">
			{connections.length === 0 && readOnly && (
				<p className="text-sm text-muted-foreground">
					No repository is connected.
				</p>
			)}
			{connections.map((connection) => (
				<section
					key={connection.id}
					aria-label={connection.repo}
					className="flex flex-col gap-4 rounded-lg border p-4"
				>
					<h2 className="text-sm font-medium">
						<a
							href={`https://github.com/${connection.repo}`}
							target="_blank"
							rel="noopener noreferrer"
							className="underline-offset-3 hover:underline"
						>
							{connection.repo}
						</a>
					</h2>
					<CopyLink
						title="Payload URL"
						hint="GitHub sends the repository's events here."
						link={`${window.location.origin}${connection.webhookPath}`}
						copiedMessage="Address copied."
					/>
					{secret?.connectionId === connection.id && (
						<CopyLink
							title="Secret"
							hint="It won't be shown again, so copy it now."
							link={secret.secret}
							copiedMessage="Secret copied."
						/>
					)}
					<StateRules
						projectId={projectId}
						connection={connection}
						readOnly={readOnly}
					/>
					{!readOnly && (
						<div className="flex flex-wrap gap-2">
							<ConfirmButton
								buttonLabel="Regenerate secret"
								title={`Make a new secret for ${connection.repo}?`}
								description="GitHub's deliveries are refused until you paste the new secret into the webhook."
								confirmLabel="Regenerate secret"
								disabled={regenerate.isPending}
								onConfirm={() =>
									regenerate.mutate({ connectionId: connection.id })
								}
							/>
							<ConfirmButton
								buttonLabel="Disconnect"
								title={`Disconnect ${connection.repo}?`}
								description="New branches, commits and pull requests from it stop showing on work items. What is already linked stays."
								confirmLabel="Disconnect"
								disabled={disconnect.isPending}
								onConfirm={() =>
									disconnect.mutate({ connectionId: connection.id })
								}
							/>
						</div>
					)}
				</section>
			))}
			{connections.length > 0 && (
				<div className="space-y-2 text-sm text-muted-foreground">
					<p>To finish, add a webhook to each repository on GitHub:</p>
					<ol className="list-decimal space-y-1 pl-5">
						<li>Open Settings, then Webhooks, then Add webhook.</li>
						<li>
							Paste the repository's payload URL and secret, and set the content
							type to application/json.
						</li>
						<li>
							Choose "Let me select individual events" and tick Branch or tag
							creation, Pushes and Pull requests.
						</li>
					</ol>
					{!readOnly && (
						<p>
							Lost a secret? Make a new one and paste it into that repository's
							webhook on GitHub.
						</p>
					)}
				</div>
			)}
			{!readOnly && (
				<form
					className="flex flex-wrap items-center gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						if (repo.trim()) connect.mutate({ projectId, repo });
					}}
				>
					<Input
						aria-label="Repository"
						placeholder="owner/name"
						className="min-w-48 flex-1 sm:w-72 sm:flex-none"
						maxLength={300}
						autoComplete="off"
						value={repo}
						onValueChange={(value) => setRepo(value)}
					/>
					<Button type="submit" disabled={!repo.trim() || connect.isPending}>
						Connect repository
					</Button>
				</form>
			)}
		</div>
	);
}

// Select needs a value for "no rule", and state ids never clash with it.
const NO_RULE = "none";

function StateRules({
	projectId,
	connection,
	readOnly,
}: {
	projectId: string;
	connection: GithubConnection;
	readOnly: boolean;
}) {
	const { id: connectionId, openedStateId, mergedStateId } = connection;
	const queryClient = useQueryClient();
	const { data: states } = useSuspenseQuery(statesQueryOptions({ projectId }));
	const items = [
		{ label: "Don't move it", value: NO_RULE },
		...states.map((state) => ({ label: state.name, value: state.id })),
	];

	const save = useMutation({
		mutationFn: updateGithubStateRules,
		onSuccess: (updated) =>
			queryClient.setQueryData(
				githubReposQueryOptions({ projectId }).queryKey,
				(connections) =>
					connections?.map((existing) =>
						existing.id === updated.id ? updated : existing,
					),
			),
		onError: (e) => toastError(e, "Couldn't save the rule."),
	});

	const rules = [
		{
			label: "When a pull request that mentions an item opens",
			hint: "Moves items that haven't started yet.",
			value: openedStateId,
			change: (id: string | null) =>
				save.mutate({ connectionId, openedStateId: id, mergedStateId }),
		},
		{
			label: "When a pull request merges",
			hint: `Moves the items it closes, like "Fixes ${projectId}-1", unless they're already complete.`,
			value: mergedStateId,
			change: (id: string | null) =>
				save.mutate({ connectionId, openedStateId, mergedStateId: id }),
		},
	];

	return (
		<div className="flex flex-col gap-3">
			<h3 className="text-sm font-medium">Move work items</h3>
			{rules.map((rule) => (
				<div
					key={rule.label}
					className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
				>
					<div className="space-y-0.5">
						<p className="text-sm">{rule.label}</p>
						<p className="text-xs text-muted-foreground">{rule.hint}</p>
					</div>
					<Select
						items={items}
						value={rule.value ?? NO_RULE}
						disabled={readOnly || save.isPending}
						onValueChange={(value) =>
							value && rule.change(value === NO_RULE ? null : value)
						}
					>
						<SelectTrigger aria-label={rule.label} className="sm:w-48">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{items.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			))}
		</div>
	);
}
