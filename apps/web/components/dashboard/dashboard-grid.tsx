import {
	ArrowLeft01Icon,
	ArrowRight01Icon,
	Delete02Icon,
	Edit02Icon,
	MoreHorizontal,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ORPCError } from "@orpc/client";
import { useQuery } from "@tanstack/react-query";
import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import { useState } from "react";
import { buttonData } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Spinner } from "#/components/ui/spinner";
import {
	type DashboardGadget,
	type DashboardWithGadgets,
	type GadgetLayout,
	gadgetResultQueryOptions,
	useGadgetMutations,
} from "#/lib/data/dashboard";
import { cn } from "#/lib/utils";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "../ui/alert-dialog";
import { GadgetDialog, type GadgetDraft } from "./gadget-dialog";
import { gadgetDefinition } from "./gadgets";

export const MAX_SIZE = 4;

// Static class names, so Tailwind finds them. Phones get one column whatever
// the width, and a gadget as tall as its content.
const WIDTH_CLASS = [
	"",
	"",
	"@3xl:col-span-2",
	"@3xl:col-span-2 @5xl:col-span-3",
	"@3xl:col-span-2 @5xl:col-span-4",
];
const HEIGHT_CLASS = [
	"",
	"@3xl:row-span-1",
	"@3xl:row-span-2",
	"@3xl:row-span-3",
	"@3xl:row-span-4",
];

const iconButton = buttonData({ variant: "ghost", size: "icon-sm" });

function GadgetBody({
	workspaceId,
	gadget,
}: {
	workspaceId: string;
	gadget: DashboardGadget;
}) {
	const result = useQuery({
		...gadgetResultQueryOptions(gadget),
		enabled: gadget.type !== "unsupported",
	});
	if (gadget.type === "unsupported") {
		return (
			<p className="text-sm text-muted-foreground">
				This version of smelp doesn't know this kind of gadget. Its owner can
				remove it.
			</p>
		);
	}
	if (result.isPending) {
		return (
			<p
				role="status"
				className="flex items-center gap-2 text-sm text-muted-foreground"
			>
				<Spinner /> Loading…
			</p>
		);
	}
	if (result.isError) {
		// The server explains a setting it can't use, like an unknown label.
		const message =
			result.error instanceof ORPCError && result.error.code === "BAD_REQUEST"
				? result.error.message
				: "This gadget couldn't load. Try again.";
		return <p className="text-sm text-muted-foreground">{message}</p>;
	}
	// The server answers with the same type the gadget has.
	const data = result.data.data;
	const View = gadgetDefinition(gadget.type).View as (props: {
		workspaceId: string;
		config: typeof gadget.config;
		data: typeof data;
	}) => React.ReactNode;
	return <View workspaceId={workspaceId} config={gadget.config} data={data} />;
}

function GadgetControls({
	gadget,
	index,
	count,
	onMove,
	onResize,
	onEdit,
	onRemove,
}: {
	gadget: DashboardGadget;
	index: number;
	count: number;
	onMove: (by: -1 | 1) => void;
	onResize: (change: Partial<Pick<GadgetLayout, "width" | "height">>) => void;
	onEdit: () => void;
	onRemove: () => void;
}) {
	return (
		<Toolbar aria-label={`Arrange ${gadget.title}`} className="flex shrink-0">
			<ToolbarButton
				{...iconButton}
				aria-label={`Move ${gadget.title} earlier`}
				disabled={index === 0}
				onClick={() => onMove(-1)}
			>
				<HugeiconsIcon icon={ArrowLeft01Icon} className="rtl:-scale-x-100" />
			</ToolbarButton>
			<ToolbarButton
				{...iconButton}
				aria-label={`Move ${gadget.title} later`}
				disabled={index === count - 1}
				onClick={() => onMove(1)}
			>
				<HugeiconsIcon icon={ArrowRight01Icon} className="rtl:-scale-x-100" />
			</ToolbarButton>
			{gadget.type !== "unsupported" && (
				<ToolbarButton
					{...iconButton}
					aria-label={`Edit ${gadget.title}`}
					onClick={onEdit}
				>
					<HugeiconsIcon icon={Edit02Icon} />
				</ToolbarButton>
			)}
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<ToolbarButton
							{...iconButton}
							aria-label={`More for ${gadget.title}`}
						/>
					}
				>
					<HugeiconsIcon icon={MoreHorizontal} />
				</DropdownMenuTrigger>
				<DropdownMenuContent>
					<DropdownMenuItem
						disabled={gadget.width >= MAX_SIZE}
						onSelect={() => onResize({ width: gadget.width + 1 })}
					>
						Wider
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={gadget.width <= 1}
						onSelect={() => onResize({ width: gadget.width - 1 })}
					>
						Narrower
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={gadget.height >= MAX_SIZE}
						onSelect={() => onResize({ height: gadget.height + 1 })}
					>
						Taller
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={gadget.height <= 1}
						onSelect={() => onResize({ height: gadget.height - 1 })}
					>
						Shorter
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={onRemove}>
						<HugeiconsIcon icon={Delete02Icon} /> Remove
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</Toolbar>
	);
}

/**
 * The dashboard's gadgets in a grid: up to four columns on a wide screen, two
 * on a narrower one, one on a phone. In edit mode each gadget moves, resizes,
 * changes its settings or goes.
 */
export function DashboardGrid({
	workspaceId,
	dashboard,
	editing,
}: {
	workspaceId: string;
	dashboard: DashboardWithGadgets;
	editing: boolean;
}) {
	const { arrange, update, remove } = useGadgetMutations(dashboard.id);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [removingId, setRemovingId] = useState<string | null>(null);
	const gadgets = dashboard.gadgets;
	const layout = (): GadgetLayout[] =>
		gadgets.map(({ id, width, height }) => ({ id, width, height }));
	const editingGadget = gadgets.find((gadget) => gadget.id === editingId);
	const removingGadget = gadgets.find((gadget) => gadget.id === removingId);

	const move = (index: number, by: -1 | 1) => {
		const next = layout();
		const [moved] = next.splice(index, 1);
		if (!moved) return;
		next.splice(index + by, 0, moved);
		arrange.mutate(next);
	};
	const resize = (
		id: string,
		change: Partial<Pick<GadgetLayout, "width" | "height">>,
	) =>
		arrange.mutate(
			layout().map((gadget) =>
				gadget.id === id ? { ...gadget, ...change } : gadget,
			),
		);

	return (
		<div className="@container">
			<ol
				aria-label="Gadgets"
				className="grid auto-rows-[minmax(11rem,auto)] grid-cols-1 gap-4 @3xl:auto-rows-[11rem] @3xl:grid-cols-2 @5xl:grid-cols-4"
			>
				{gadgets.map((gadget, index) => (
					<li
						key={gadget.id}
						aria-label={gadget.title}
						data-width={gadget.width}
						data-height={gadget.height}
						className={cn(
							"flex min-w-0 flex-col gap-2 rounded-md border bg-card p-3",
							WIDTH_CLASS[gadget.width],
							HEIGHT_CLASS[gadget.height],
							editing && "border-dashed",
						)}
					>
						<div className="flex min-h-8 items-center justify-between gap-2">
							<h2 className="truncate text-sm font-medium" title={gadget.title}>
								{gadget.title}
							</h2>
							{editing && (
								<GadgetControls
									gadget={gadget}
									index={index}
									count={gadgets.length}
									onMove={(by) => move(index, by)}
									onResize={(change) => resize(gadget.id, change)}
									onEdit={() => setEditingId(gadget.id)}
									onRemove={() => setRemovingId(gadget.id)}
								/>
							)}
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto">
							<GadgetBody workspaceId={workspaceId} gadget={gadget} />
						</div>
					</li>
				))}
			</ol>
			{editingGadget && editingGadget.type !== "unsupported" && (
				<GadgetDialog
					workspaceId={workspaceId}
					open={editingId !== null}
					onOpenChange={(open) => !open && setEditingId(null)}
					title="Edit gadget"
					initial={
						{
							type: editingGadget.type,
							title: editingGadget.title,
							config: editingGadget.config,
						} as GadgetDraft
					}
					canChangeType={false}
					submitLabel="Save"
					isPending={update.isPending}
					onSubmit={(draft) =>
						update.mutate(
							{
								id: editingGadget.id,
								title: draft.title,
								config: draft.config,
							},
							{ onSuccess: () => setEditingId(null) },
						)
					}
				/>
			)}
			<AlertDialog
				open={removingGadget !== undefined}
				onOpenChange={(open) => !open && setRemovingId(null)}
				pendingAnnouncement="Removing gadget"
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							Remove "{removingGadget?.title}"?
						</AlertDialogTitle>
						<AlertDialogDescription>
							The gadget leaves this dashboard. Work items don't change.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							// onError already reports the failure.
							action={() =>
								removingGadget
									? remove
											.mutateAsync({ id: removingGadget.id })
											.catch(() => {})
									: undefined
							}
						>
							Remove gadget
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
