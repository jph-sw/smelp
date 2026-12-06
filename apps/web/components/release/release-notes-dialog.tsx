import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { releaseNotesQueryOptions } from "#/lib/data/release";
import { copyToClipboard } from "../copy-link";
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
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";

function download(markdown: string, fileName: string) {
	const url = URL.createObjectURL(
		new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	link.click();
	URL.revokeObjectURL(url);
}

// The notes come from the server, so the page, the API and integrations all write
// the same Markdown. They load when the dialog opens, so they are never stale.
export function ReleaseNotesDialog({
	releaseId,
	releaseName,
}: {
	releaseId: string;
	releaseName: string;
}) {
	const [open, setOpen] = useState(false);
	const notes = useQuery({
		...releaseNotesQueryOptions({ id: releaseId }),
		enabled: open,
	});

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger render={<Button variant="outline" />}>
				Release notes
			</DialogTrigger>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Release notes for {releaseName}</DialogTitle>
					<DialogDescription>
						The completed work items with this fix release, by type, as
						Markdown.
					</DialogDescription>
				</DialogHeader>
				{notes.data ? (
					<Textarea
						readOnly
						aria-label="Release notes Markdown"
						className="min-h-72 font-mono text-xs"
						value={notes.data.markdown}
						onFocus={(event) => event.target.select()}
					/>
				) : notes.isError ? (
					<p className="text-sm text-destructive">
						Couldn't write the release notes. Close this and try again.
					</p>
				) : (
					<div className="flex min-h-72 items-center justify-center">
						<Spinner />
					</div>
				)}
				<DialogFooter>
					<Button
						variant="outline"
						disabled={!notes.data}
						onClick={() =>
							notes.data && download(notes.data.markdown, notes.data.fileName)
						}
					>
						Download
					</Button>
					<Button
						disabled={!notes.data}
						onClick={() =>
							notes.data &&
							copyToClipboard(notes.data.markdown, "Release notes copied.")
						}
					>
						Copy
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
