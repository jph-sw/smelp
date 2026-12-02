import type { ProjectMember } from "@smelp/db";
import { useRouter } from "@tanstack/react-router";
import { EditorContent, type UseEditorOptions, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { cn } from "#/lib/utils";
import {
	parseMarkdown,
	refreshWorkItemKeyLinks,
	richTextExtensions,
	WorkItemKeys,
} from "./extensions";
import { useWorkItemKeyLinks } from "./work-item-key-links";

// Shows a Markdown string the way RichTextEditor does, read-only. It carries
// none of the editing machinery, so a page can show many of these cheaply.
//
// With `mentions`, mentions show those project members' current names. Work
// item keys in the text link to their items, for those the viewer can read.
export function RichTextView({
	value,
	mentions,
	className,
	...aria
}: {
	value: string;
	mentions?: { members: ProjectMember[]; currentUserId: string | undefined };
	className?: string;
	"aria-label"?: string;
	"aria-labelledby"?: string;
	"aria-describedby"?: string;
}) {
	// Absent outside a router, as in tests that render the view alone.
	const router = useRouter({ warn: false });
	const [workItemKeys, setWorkItemKeys] = useState<string[]>([]);
	const keyLinksById = useWorkItemKeyLinks(workItemKeys);

	// The editor is made once, so its lookups read these through a ref.
	const latest = useRef({ mentions, keyLinksById });
	latest.current = { mentions, keyLinksById };

	// Made once: Tiptap compares the options on every render and reconfigures the
	// view when they differ.
	const [options] = useState(
		(): UseEditorOptions => ({
			editable: false,
			content: parseMarkdown(value),
			extensions: [
				...richTextExtensions({
					markdown: false,
					mentionLookup: (id) => {
						const { mentions } = latest.current;
						const member = mentions?.members.find((m) => m.userId === id);
						return (
							member && {
								name: member.displayName,
								self: member.userId === mentions?.currentUserId,
							}
						);
					},
				}),
				WorkItemKeys.configure({
					lookup: (key) => latest.current.keyLinksById.get(key),
					// The view is created while this component renders.
					onKeys: (keys) => queueMicrotask(() => setWorkItemKeys(keys)),
					navigate: (href) => router.navigate({ href }),
				}),
			],
			editorProps: {
				attributes: { role: "group", ...aria, class: "rich-text" },
				// ProseMirror marks every Escape as handled, which hides it from a
				// dialog around the text, so Escape skips ProseMirror.
				handleDOMEvents: { keydown: (_view, event) => event.key === "Escape" },
			},
		}),
	);
	const editor = useEditor(options);

	const shown = useRef(value);
	useEffect(() => {
		if (!editor || value === shown.current) return;
		editor.commands.setContent(parseMarkdown(value), { emitUpdate: false });
		shown.current = value;
	}, [editor, value]);

	useEffect(() => {
		if (!editor || editor.isDestroyed || keyLinksById.size === 0) return;
		refreshWorkItemKeyLinks(editor.view);
	}, [editor, keyLinksById]);

	return (
		<div className={cn("relative", className)}>
			<EditorContent editor={editor} />
		</div>
	);
}
