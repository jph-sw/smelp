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
	githubRepoQueryOptions,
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
		const repo = () =>
			queryClient.ensureQueryData(githubRepoQueryOptions({ projectId }));
		// Only project admins can read the connection. An instance admin always
		// is one, so theirs loads alongside; anyone else's role comes first.
		if (viewer.mode === "instanceAdmin") {
			await Promise.all([
				ensureProjectAccessData(queryClient, projectId),
				repo(),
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
				repo(),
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
			<GithubConnection projectId={projectId} readOnly={isArchived} />
		</div>
	);
}

function GithubConnection({
	projectId,
	readOnly,
}: {
	projectId: string;
	readOnly: boolean;
}) {
	const queryClient = useQueryClient();
	const options = githubRepoQueryOptions({ projectId });
	const { data: connection } = useSuspenseQuery(options);
	// Only connecting and regenerating return the secret, so it shows until the
	// page is left and is never read back.
	const [secret, setSecret] = useState<string | null>(null);
	const [repo, setRepo] = useState("");

	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: options.queryKey });
	const showSecret = async (result: { secret: string }) => {
		setSecret(result.secret);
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
		onSuccess: async () => {
			setSecret(null);
			await refresh();
		},
		onError: (e) => toastError(e, "Couldn't disconnect the repository."),
	});

	if (!connection) {
		if (readOnly) {
			return (
				<p className="text-sm text-muted-foreground">
					No repository is connected.
				</p>
			);
		}
		return (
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
		);
	}

	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm">
				Connected to{" "}
				<a
					href={`https://github.com/${connection.repo}`}
					target="_blank"
					rel="noopener noreferrer"
					className="font-medium underline-offset-3 hover:underline"
				>
					{connection.repo}
				</a>
				.
			</p>
			<CopyLink
				title="Payload URL"
				hint="GitHub sends the repository's events here."
				link={`${window.location.origin}${connection.webhookPath}`}
				copiedMessage="Address copied."
			/>
			{secret && (
				<CopyLink
					title="Secret"
					hint="It won't be shown again, so copy it now."
					link={secret}
					copiedMessage="Secret copied."
				/>
			)}
			<div className="space-y-2 text-sm text-muted-foreground">
				<p>To finish, add a webhook to the repository on GitHub:</p>
				<ol className="list-decimal space-y-1 pl-5">
					<li>Open Settings, then Webhooks, then Add webhook.</li>
					<li>
						Paste the payload URL and the secret, and set the content type to
						application/json.
					</li>
					<li>
						Choose "Let me select individual events" and tick Branch or tag
						creation, Pushes and Pull requests.
					</li>
				</ol>
				{!secret && !readOnly && (
					<p>
						Lost the secret? Make a new one and paste it into the webhook on
						GitHub.
					</p>
				)}
			</div>
			<StateRules
				projectId={projectId}
				openedStateId={connection.openedStateId}
				mergedStateId={connection.mergedStateId}
				readOnly={readOnly}
			/>
			{!readOnly && (
				<div className="flex flex-wrap gap-2">
					<ConfirmButton
						buttonLabel="Regenerate secret"
						title="Make a new secret?"
						description="GitHub's deliveries are refused until you paste the new secret into the webhook."
						confirmLabel="Regenerate secret"
						disabled={regenerate.isPending}
						onConfirm={() => regenerate.mutate({ projectId })}
					/>
					<ConfirmButton
						buttonLabel="Disconnect"
						title={`Disconnect ${connection.repo}?`}
						description="New branches, commits and pull requests stop showing on work items. What is already linked stays."
						confirmLabel="Disconnect"
						disabled={disconnect.isPending}
						onConfirm={() => disconnect.mutate({ projectId })}
					/>
				</div>
			)}
		</div>
	);
}

// Select needs a value for "no rule", and state ids never clash with it.
const NO_RULE = "none";

function StateRules({
	projectId,
	openedStateId,
	mergedStateId,
	readOnly,
}: {
	projectId: string;
	openedStateId: string | null;
	mergedStateId: string | null;
	readOnly: boolean;
}) {
	const queryClient = useQueryClient();
	const { data: states } = useSuspenseQuery(statesQueryOptions({ projectId }));
	const items = [
		{ label: "Don't move it", value: NO_RULE },
		...states.map((state) => ({ label: state.name, value: state.id })),
	];

	const save = useMutation({
		mutationFn: updateGithubStateRules,
		onSuccess: (connection) =>
			queryClient.setQueryData(
				githubRepoQueryOptions({ projectId }).queryKey,
				connection,
			),
		onError: (e) => toastError(e, "Couldn't save the rule."),
	});

	const rules = [
		{
			label: "When a pull request that mentions an item opens",
			hint: "Moves items that haven't started yet.",
			value: openedStateId,
			change: (id: string | null) =>
				save.mutate({ projectId, openedStateId: id, mergedStateId }),
		},
		{
			label: "When a pull request merges",
			hint: `Moves the items it closes, like "Fixes ${projectId}-1", unless they're already complete.`,
			value: mergedStateId,
			change: (id: string | null) =>
				save.mutate({ projectId, openedStateId, mergedStateId: id }),
		},
	];

	return (
		<div className="flex flex-col gap-3">
			<h2 className="text-sm font-medium">Move work items</h2>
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
