import type { ProjectMember } from "@smelp/db";
import { RichTextEditor } from "../rich-text/rich-text-editor";
import { RichTextView } from "../rich-text/rich-text-view";

// Edited in place, like the title: leaving it saves, and Escape throws the edit
// away. Uploads go to this work item.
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
	onSave: (value: string) => void;
}) {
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
				value={value}
				issueId={issueId}
				mentions={mentions}
				aria-label="Description"
				placeholder="Add a description"
				className="rounded-sm px-1 py-0.5 hover:bg-accent/40 has-[:focus]:bg-transparent"
				onCommit={onSave}
			/>
			<p className="px-1 text-xs text-muted-foreground">Type / for commands</p>
		</div>
	);
}
