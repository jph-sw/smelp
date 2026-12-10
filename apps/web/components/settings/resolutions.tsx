import {
	ArrowDown01Icon,
	ArrowUp01Icon,
	Delete02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { tables } from "@smelp/db";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Suspense, useState } from "react";
import {
	createResolution,
	deleteResolution,
	reorderResolutions,
	resolutionsQueryOptions,
	updateResolution,
} from "#/lib/data/resolution";
import { toastError } from "#/lib/errors";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";

type Resolution = tables["resolution"];

function DeleteResolutionButton({
	resolution,
	others,
	onDelete,
}: {
	resolution: Resolution;
	others: Resolution[];
	onDelete: (moveToResolutionId: string) => void;
}) {
	const [chosen, setChosen] = useState("");
	const target = others.some((other) => other.id === chosen)
		? chosen
		: (others[0]?.id ?? "");
	const items = others.map((other) => ({ label: other.name, value: other.id }));

	if (others.length === 0) {
		return (
			<Button
				variant="ghost"
				size="icon"
				disabled
				aria-label={`${resolution.name} is the only resolution and can't be deleted`}
				title="A project keeps at least one resolution"
			>
				<HugeiconsIcon icon={Delete02Icon} />
			</Button>
		);
	}

	return (
		<AlertDialog>
			<AlertDialogTrigger
				aria-label={`Delete ${resolution.name}`}
				render={<Button variant="ghost" size="icon" />}
			>
				<HugeiconsIcon icon={Delete02Icon} />
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete "{resolution.name}"?</AlertDialogTitle>
					<AlertDialogDescription>
						Closed work items with this resolution get the one you choose.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<Select
					items={items}
					value={target}
					onValueChange={(next) => next && setChosen(next)}
				>
					<SelectTrigger aria-label="Give their work items" className="w-full">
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
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogCancel
						variant="destructive"
						onClick={() => onDelete(target)}
					>
						Delete resolution
					</AlertDialogCancel>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/**
 * A project's resolutions: why a completed or cancelled item was closed. The
 * first is what an item gets when it's closed without choosing.
 */
export function ResolutionSettings({ projectId }: { projectId: string }) {
	return (
		<Suspense fallback={null}>
			<ResolutionList projectId={projectId} />
		</Suspense>
	);
}

function ResolutionList({ projectId }: { projectId: string }) {
	const queryClient = useQueryClient();
	const options = resolutionsQueryOptions({ projectId });
	const { data: resolutions } = useSuspenseQuery(options);
	const [newName, setNewName] = useState("");

	const refresh = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: options.queryKey }),
			queryClient.invalidateQueries({ queryKey: ["issue"] }),
		]);
	const handlers = {
		onSettled: refresh,
		onError: (e: Error) => toastError(e),
	};
	const update = useMutation({ mutationFn: updateResolution, ...handlers });
	const remove = useMutation({ mutationFn: deleteResolution, ...handlers });
	const reorder = useMutation({ mutationFn: reorderResolutions, ...handlers });
	const create = useMutation({
		mutationFn: createResolution,
		...handlers,
		onSuccess: () => setNewName(""),
	});

	const move = (index: number, offset: number) => {
		const resolutionIds = resolutions.map((resolution) => resolution.id);
		const [moved] = resolutionIds.splice(index, 1);
		if (moved === undefined) return;
		resolutionIds.splice(index + offset, 0, moved);
		reorder.mutate({ projectId, resolutionIds });
	};

	return (
		<section
			aria-labelledby="resolutions-heading"
			className="flex flex-col gap-4 border-t pt-6"
		>
			<div className="flex flex-col gap-1">
				<h2 id="resolutions-heading" className="text-base font-medium">
					Resolutions
				</h2>
				<p className="text-sm text-muted-foreground">
					Why a completed or cancelled work item was closed. Completing an item
					gives it the first one, and cancelling one asks which.
				</p>
			</div>
			<ul className="flex flex-col gap-2">
				{resolutions.map((resolution, index) => (
					<li key={resolution.id} className="flex flex-wrap items-center gap-2">
						<div className="flex">
							<Button
								variant="ghost"
								size="icon"
								aria-label={`Move ${resolution.name} up`}
								disabled={index === 0 || reorder.isPending}
								onClick={() => move(index, -1)}
							>
								<HugeiconsIcon icon={ArrowUp01Icon} />
							</Button>
							<Button
								variant="ghost"
								size="icon"
								aria-label={`Move ${resolution.name} down`}
								disabled={index === resolutions.length - 1 || reorder.isPending}
								onClick={() => move(index, 1)}
							>
								<HugeiconsIcon icon={ArrowDown01Icon} />
							</Button>
						</div>
						<Input
							aria-label={`${resolution.name} name`}
							className="min-w-32 flex-1 sm:w-48 sm:flex-none"
							maxLength={32}
							defaultValue={resolution.name}
							key={resolution.name}
							onBlur={(event) => {
								const name = event.target.value.trim();
								if (!name) {
									event.target.value = resolution.name;
								} else if (name !== resolution.name) {
									update.mutate({ id: resolution.id, name });
								}
							}}
						/>
						{index === 0 && (
							<span className="text-xs text-muted-foreground">Default</span>
						)}
						<DeleteResolutionButton
							resolution={resolution}
							others={resolutions.filter((other) => other.id !== resolution.id)}
							onDelete={(moveToResolutionId) =>
								remove.mutate({ id: resolution.id, moveToResolutionId })
							}
						/>
					</li>
				))}
			</ul>
			<form
				className="flex flex-wrap items-center gap-2"
				onSubmit={(event) => {
					event.preventDefault();
					if (newName.trim()) create.mutate({ projectId, name: newName });
				}}
			>
				<Input
					aria-label="New resolution name"
					placeholder="New resolution name"
					className="min-w-32 flex-1 sm:w-48 sm:flex-none"
					maxLength={32}
					value={newName}
					onValueChange={(value) => setNewName(value)}
				/>
				<Button type="submit" disabled={!newName.trim() || create.isPending}>
					Add resolution
				</Button>
			</form>
		</section>
	);
}
