import { FolderTransferIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { invalidateCycles } from "#/lib/data/cycle";
import { moveIssue } from "#/lib/data/issue";
import { moduleQueryKeys } from "#/lib/data/module";
import { projectsQueryOptions } from "#/lib/data/project";
import { toastError } from "#/lib/errors";
import { Button } from "../ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "../ui/dialog";
import { Label } from "../ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";
import { toast } from "../ui/toast";

/** Moves the item to another project the viewer can write to, under a new key. */
export function MoveItemDialog({
	workspaceId,
	issue,
}: {
	workspaceId: string;
	issue: { id: string; projectId: string };
}) {
	const [open, setOpen] = useState(false);
	const [projectId, setProjectId] = useState<string | null>(null);
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const { data: projects = [] } = useQuery({
		...projectsQueryOptions({ workspaceId }),
		enabled: open,
	});
	const targets = projects
		.filter(
			(project) =>
				project.id !== issue.projectId &&
				!project.isArchived &&
				project.isMember &&
				project.role !== "guest",
		)
		.map((project) => ({
			value: project.id,
			label: `${project.name} (${project.id})`,
		}));

	const { mutate: move, isPending } = useMutation({
		mutationFn: moveIssue,
		onSuccess: async (moved) => {
			setOpen(false);
			toast({
				type: "success",
				description: `Moved ${issue.id} to ${moved.id}.`,
			});
			navigate({
				to: "/$id/browse/$issueId",
				params: { id: workspaceId, issueId: moved.id },
				replace: true,
			});
			await Promise.all([
				...[issue.projectId, moved.projectId].flatMap((id) => [
					queryClient.invalidateQueries({ queryKey: ["issues", id] }),
					invalidateCycles(queryClient, id),
					...moduleQueryKeys(id).map((queryKey) =>
						queryClient.invalidateQueries({ queryKey }),
					),
				]),
				queryClient.invalidateQueries({ queryKey: ["my-issues"] }),
				queryClient.removeQueries({ queryKey: ["issue", issue.id] }),
			]);
		},
		onError: (e) => toastError(e, "Couldn't move the work item."),
	});

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) setProjectId(null);
			}}
		>
			<DialogTrigger
				render={
					<Button variant="ghost" size="xs" className="text-muted-foreground" />
				}
			>
				<HugeiconsIcon icon={FolderTransferIcon} />
				Move<span className="sr-only"> to another project</span>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Move {issue.id} to another project</DialogTitle>
					<DialogDescription>
						It gets a new key there, and {issue.id} keeps leading to it.
						Comments, history, links and attachments come along. Its cycle,
						module, parent and labels the other project lacks stay behind, and
						its sub-items stay in this project.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (projectId) move({ id: issue.id, projectId });
					}}
				>
					<div className="flex flex-col gap-1.5">
						<Label id="move-item-project">Project</Label>
						<Select
							items={targets}
							value={projectId}
							placeholder={
								targets.length > 0
									? "Choose a project"
									: "No other project you can write to"
							}
							onValueChange={(next) => setProjectId(next)}
						>
							<SelectTrigger
								aria-labelledby="move-item-project"
								className="w-full"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{targets.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<DialogFooter>
						<Button type="submit" disabled={!projectId || isPending}>
							Move work item
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
