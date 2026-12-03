import { Add01Icon, ViewIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProjectMember } from "@smelp/db";
import {
	useMutation,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { currentUserQueryOptions } from "#/lib/auth";
import {
	addWatcher,
	setWatching,
	watchersQueryOptions,
} from "#/lib/data/issue";
import { toastError } from "#/lib/errors";
import {
	MemberAvatar,
	PeopleContent,
	peopleListItems,
	sortMembers,
} from "../people/people-picker";
import { Button } from "../ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "../ui/popover";
import { Select, SelectTrigger } from "../ui/select";

export function WatchersMenu({
	issueId,
	members,
}: {
	issueId: string;
	members: ProjectMember[];
}) {
	const queryClient = useQueryClient();
	const options = watchersQueryOptions({ issueId });
	const { data } = useQuery(options);
	const { data: user } = useSuspenseQuery(currentUserQueryOptions);

	const onSuccess = (result: NonNullable<typeof data>) =>
		queryClient.setQueryData(options.queryKey, result);

	const toggle = useMutation({
		mutationFn: (watching: boolean) => setWatching({ issueId, watching }),
		onSuccess: (result) => {
			onSuccess(result);
			queryClient.invalidateQueries({ queryKey: ["my-issues"] });
		},
		onError: (e) => toastError(e, "Couldn't change whether you watch this."),
	});
	const add = useMutation({
		mutationFn: (userId: string) => addWatcher({ issueId, userId }),
		onSuccess,
		onError: (e) => toastError(e, "Couldn't add that watcher."),
	});

	if (!data?.canWatch) return null;

	const watcherIds = new Set(data.watchers.map((watcher) => watcher.id));
	const candidates = sortMembers(
		members.filter(
			(member) => member.userId !== user?.id && !watcherIds.has(member.userId),
		),
		user?.id,
	);
	const label = data.watching ? "Watching" : "Watch";

	return (
		<Popover>
			<PopoverTrigger
				aria-label={`${label}, ${data.count} ${data.count === 1 ? "watcher" : "watchers"}`}
				data-watching={data.watching ? "" : undefined}
				className="ml-auto flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs text-muted-foreground hover:border-foreground/30 data-watching:border-primary data-watching:bg-primary/10 data-watching:text-foreground"
			>
				<HugeiconsIcon icon={ViewIcon} aria-hidden className="size-3.5" />
				{label}
				<span className="tabular-nums">{data.count}</span>
			</PopoverTrigger>
			<PopoverContent align="end" className="gap-1 p-2 text-sm">
				<PopoverTitle className="px-1 text-xs font-medium text-muted-foreground">
					Watchers
				</PopoverTitle>
				{data.watchers.length === 0 ? (
					<p className="px-1 py-1 text-muted-foreground">
						Nobody watches this yet.
					</p>
				) : (
					<ul className="max-h-60 overflow-y-auto">
						{data.watchers.map((watcher) => (
							<li
								key={watcher.id}
								className="flex items-center gap-2 px-1 py-1"
							>
								<MemberAvatar
									member={{ displayName: watcher.name, image: watcher.image }}
									className="size-5 text-[0.625rem]"
								/>
								<span className="min-w-0 truncate">{watcher.name}</span>
								{watcher.id === user?.id && (
									<span className="shrink-0 text-muted-foreground">(you)</span>
								)}
							</li>
						))}
					</ul>
				)}
				<Select
					modal={false}
					items={peopleListItems(candidates)}
					value={null}
					onValueChange={(userId) => userId != null && add.mutate(userId)}
					itemToLabel={(id) =>
						candidates.find((member) => member.userId === id)?.displayName ?? ""
					}
				>
					<SelectTrigger
						aria-label="Add watcher"
						render={<Button variant="ghost" size="sm" />}
						className="justify-start"
					>
						<HugeiconsIcon icon={Add01Icon} aria-hidden />
						Add watcher
					</SelectTrigger>
					<PeopleContent
						people={candidates}
						currentUserId={user?.id}
						emptyLabel={
							candidates.length === 0
								? "Everyone in the project is watching."
								: undefined
						}
					/>
				</Select>
				<Button
					variant="outline"
					size="sm"
					disabled={toggle.isPending}
					onClick={() => toggle.mutate(!data.watching)}
				>
					{data.watching ? "Stop watching" : "Watch"}
				</Button>
			</PopoverContent>
		</Popover>
	);
}
