import { useState } from "react";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";

function NameForm({
	initialName,
	submitLabel,
	isPending,
	onSubmit,
}: {
	initialName: string;
	submitLabel: string;
	isPending: boolean;
	onSubmit: (name: string) => void;
}) {
	const [name, setName] = useState(initialName);
	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (name.trim()) onSubmit(name.trim());
			}}
		>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="dashboard-name">Name</Label>
				<Input
					id="dashboard-name"
					required
					maxLength={60}
					placeholder="My week"
					value={name}
					onValueChange={(value) => setName(value)}
				/>
			</div>
			<DialogFooter>
				<Button type="submit" disabled={!name.trim() || isPending}>
					{submitLabel}
				</Button>
			</DialogFooter>
		</form>
	);
}

/** Names a new dashboard, or renames one. */
export function DashboardNameDialog({
	open,
	onOpenChange,
	title,
	initialName,
	submitLabel,
	isPending,
	onSubmit,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	initialName: string;
	submitLabel: string;
	isPending: boolean;
	onSubmit: (name: string) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
				</DialogHeader>
				{/* Mounted fresh on each open, so it starts from initialName. */}
				{open && (
					<NameForm
						initialName={initialName}
						submitLabel={submitLabel}
						isPending={isPending}
						onSubmit={onSubmit}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
