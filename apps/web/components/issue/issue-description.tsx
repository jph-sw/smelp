import { ORPCError } from "@orpc/client";
import type { ProjectMember } from "@smelp/db";
import { useEffect, useRef, useState } from "react";
import { RichTextEditor } from "../rich-text/rich-text-editor";
import { RichTextView } from "../rich-text/rich-text-view";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { toast } from "../ui/toast";

// The text saved meanwhile, when a save was refused because the description
// changed since the edit began.
export function descriptionConflict(error: unknown): string | null {
	if (!(error instanceof ORPCError) || error.code !== "CONFLICT") return null;
	const description = (error.data as { description?: unknown } | undefined)
		?.description;
	return typeof description === "string" ? description : null;
}

type Conflict = { mine: string; theirs: string };

// A refusal that arrives after the page closed, or an open conflict left behind,
// still offers your text. It's read when copied, so it includes a last edit
// committed as the editor unmounts.
const offerCopy = (text: () => string) =>
	toast({
		type: "warning",
		description:
			"Someone else changed a description you were editing, so your text wasn't saved.",
		action: { label: "Copy your text", onAction: () => copyText(text()) },
	});

const copyText = (text: string) =>
	navigator.clipboard.writeText(text).then(
		() => toast({ type: "success", description: "Copied your text." }),
		() => toast({ type: "error", description: "Couldn't copy your text." }),
	);

// Edited in place, like the title: leaving it saves, and Escape throws the edit
// away. Uploads go to this work item.
//
// A save says what the edit started from. When someone else saved in the
// meantime, the save is refused: the editor keeps your text, their text shows
// beside it, and you choose which to keep.
export function IssueDescription({
	issueId,
	value,
	canWrite,
	mentions,
	onSave,
}: {
	issueId: string;
	value: string;
	canWrite: boolean;
	mentions: { members: ProjectMember[]; currentUserId: string | undefined };
	// Rejects when the save fails.
	onSave: (value: string, base: string) => Promise<unknown>;
}) {
	const [conflict, setConflict] = useState<Conflict | null>(null);
	const [saving, setSaving] = useState(false);
	// Your latest text, read by the buttons: clicking one first blurs the editor,
	// which commits an edit before the click's render.
	const mine = useRef("");
	const mounted = useRef(true);
	const inConflict = useRef(false);
	inConflict.current = conflict !== null;

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			if (inConflict.current) offerCopy(() => mine.current);
		};
	}, []);

	useEffect(() => {
		if (!conflict) return;
		const warn = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [conflict]);

	const save = async (text: string, base: string) => {
		try {
			await onSave(text, base);
			return true;
		} catch (error) {
			const theirs = descriptionConflict(error);
			if (theirs === null) return false;
			mine.current = text;
			if (mounted.current) setConflict({ mine: text, theirs });
			else offerCopy(() => mine.current);
			return false;
		}
	};

	const commit = (text: string, base: string) => {
		// While a conflict is open, only the buttons save.
		if (inConflict.current) {
			mine.current = text;
			setConflict((current) => current && { ...current, mine: text });
			return;
		}
		save(text, base);
	};

	const saveMine = async () => {
		if (!conflict) return;
		setSaving(true);
		const saved = await save(mine.current, conflict.theirs);
		if (!mounted.current) return;
		setSaving(false);
		if (saved) setConflict(null);
	};

	if (!canWrite) {
		return value ? (
			<RichTextView
				value={value}
				mentions={mentions}
				aria-label="Description"
			/>
		) : (
			<p className="text-sm text-muted-foreground">No description.</p>
		);
	}

	return (
		<div className="-ml-1 space-y-1">
			<RichTextEditor
				value={conflict ? conflict.mine : value}
				issueId={issueId}
				mentions={mentions}
				aria-label="Description"
				placeholder="Add a description"
				className="rounded-sm px-1 py-0.5 hover:bg-accent/40 has-[:focus]:bg-transparent"
				onCommit={commit}
			/>
			{conflict ? (
				<Alert className="mx-1 gap-2">
					<AlertTitle>
						Someone else changed this description while you were editing
					</AlertTitle>
					<AlertDescription>
						Your text above isn't saved yet. Their version is below. Copy what
						you need from it, then choose which to keep.
					</AlertDescription>
					<div className="max-h-64 overflow-auto rounded-sm border bg-muted/40 px-2 py-1">
						{conflict.theirs ? (
							<RichTextView
								value={conflict.theirs}
								mentions={mentions}
								aria-label="Their description"
							/>
						) : (
							<p className="text-muted-foreground">They cleared it.</p>
						)}
					</div>
					<div className="flex flex-wrap gap-2">
						<Button size="sm" disabled={saving} onClick={saveMine}>
							Save mine
						</Button>
						<Button
							size="sm"
							variant="outline"
							disabled={saving}
							onClick={() => setConflict(null)}
						>
							Use theirs
						</Button>
					</div>
				</Alert>
			) : (
				<p className="px-1 text-xs text-muted-foreground">
					Type / for commands
				</p>
			)}
		</div>
	);
}
