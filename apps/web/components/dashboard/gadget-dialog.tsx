import type { GadgetConfig, GadgetTypeName } from "@smelp/api";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { GADGET_TYPES, gadgetDefinition, gadgetDefinitions } from "./gadgets";

export type GadgetDraft = {
	[T in GadgetTypeName]: { type: T; title: string; config: GadgetConfig<T> };
}[GadgetTypeName];

export const newGadgetDraft = (type: GadgetTypeName): GadgetDraft => {
	const definition = gadgetDefinition(type);
	return {
		type,
		title: definition.defaultTitle,
		config: definition.defaultConfig(),
	} as GadgetDraft;
};

const TYPE_ITEMS = GADGET_TYPES.map((type) => ({
	value: type,
	label: gadgetDefinitions[type].label,
}));

function GadgetForm({
	workspaceId,
	initial,
	canChangeType,
	submitLabel,
	isPending,
	onSubmit,
}: {
	workspaceId: string;
	initial: GadgetDraft;
	canChangeType: boolean;
	submitLabel: string;
	isPending: boolean;
	onSubmit: (draft: GadgetDraft) => void;
}) {
	const [draft, setDraft] = useState<GadgetDraft>(initial);
	const definition = gadgetDefinition(draft.type);
	const ConfigForm = definition.ConfigForm as (props: {
		workspaceId: string;
		value: GadgetDraft["config"];
		onChange: (value: GadgetDraft["config"]) => void;
		disabled?: boolean;
	}) => React.ReactNode;
	const complete =
		draft.title.trim() !== "" &&
		(definition.isComplete as (config: GadgetDraft["config"]) => boolean)(
			draft.config,
		);
	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (complete) onSubmit({ ...draft, title: draft.title.trim() });
			}}
		>
			{canChangeType && TYPE_ITEMS.length > 1 && (
				<div className="flex flex-col gap-1.5">
					<span className="text-sm font-medium">Type</span>
					<Select
						items={TYPE_ITEMS}
						value={draft.type}
						onValueChange={(next) =>
							next != null && setDraft(newGadgetDraft(next as GadgetTypeName))
						}
					>
						<SelectTrigger aria-label="Type" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{TYPE_ITEMS.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<p className="text-xs text-muted-foreground">
						{definition.description}
					</p>
				</div>
			)}
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="gadget-title">Title</Label>
				<Input
					id="gadget-title"
					required
					maxLength={80}
					value={draft.title}
					onValueChange={(title) => setDraft({ ...draft, title })}
				/>
			</div>
			<ConfigForm
				workspaceId={workspaceId}
				value={draft.config}
				disabled={isPending}
				onChange={(config) => setDraft({ ...draft, config } as GadgetDraft)}
			/>
			<DialogFooter>
				<Button type="submit" disabled={!complete || isPending}>
					{submitLabel}
				</Button>
			</DialogFooter>
		</form>
	);
}

export function GadgetDialog({
	workspaceId,
	open,
	onOpenChange,
	title,
	initial,
	canChangeType,
	submitLabel,
	isPending,
	onSubmit,
}: {
	workspaceId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	initial: GadgetDraft;
	canChangeType: boolean;
	submitLabel: string;
	isPending: boolean;
	onSubmit: (draft: GadgetDraft) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>
						A gadget only ever shows work items the person looking at it can
						read.
					</DialogDescription>
				</DialogHeader>
				{/* Mounted fresh on each open, so it starts from `initial`. */}
				{open && (
					<GadgetForm
						workspaceId={workspaceId}
						initial={initial}
						canChangeType={canChangeType}
						submitLabel={submitLabel}
						isPending={isPending}
						onSubmit={onSubmit}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
