import {
	type AnyExtension,
	Extension,
	type JSONContent,
	Node,
} from "@tiptap/core";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Image } from "@tiptap/extension-image";
import { Link } from "@tiptap/extension-link";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import {
	Table,
	TableCell,
	TableHeader,
	TableRow,
} from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { StarterKit } from "@tiptap/starter-kit";
import { Marked, type marked, Tokenizer, type Tokens } from "marked";
import { isAttachmentUrl } from "#/lib/attachment-url";
import type { WorkItemKeyLink } from "#/lib/data/issue";

const safeProtocols = new Set(["http:", "https:", "mailto:"]);

// Browsers drop tabs and newlines inside a URL and trim control characters
// around it, so "java\tscript:" still runs. Such an href is refused outright,
// and the rest is parsed the way the browser will, against a placeholder base
// so a path without a scheme counts as https.
export function isSafeHref(href: string | null | undefined) {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it rejects.
	if (!href || /[\u0000-\u001f\u007f]/.test(href)) return false;
	try {
		return safeProtocols.has(new URL(href, "https://example.invalid").protocol);
	} catch {
		return false;
	}
}

// Raw HTML in a description is shown as the text it is, never parsed into
// nodes. The one exception is <br>, which is how a line break inside a table
// cell is written.
function htmlAsTextMarked() {
	const instance = new Marked({ gfm: true, breaks: true });
	instance.use({
		tokenizer: {
			html(src) {
				const token = Tokenizer.prototype.html.call(this, src);
				if (!token) return false;
				const text = token.text.trimEnd();
				const paragraph: Tokens.Paragraph = {
					type: "paragraph",
					raw: token.raw,
					text,
					tokens: this.lexer.inline(text),
				};
				// marked types each tokenizer by the token it makes by default.
				return paragraph as unknown as Tokens.HTML;
			},
			tag(src) {
				const token = Tokenizer.prototype.tag.call(this, src);
				if (!token) return false;
				const replacement: Tokens.Br | Tokens.Text = /^<br\s*\/?>$/i.test(
					token.raw,
				)
					? { type: "br", raw: token.raw }
					: { type: "text", raw: token.raw, text: token.raw };
				return replacement as unknown as Tokens.Tag;
			},
		},
	});
	// The extension asks for marked's default export, but only uses what an
	// instance has too. Its own instance keeps the tokenizers above, and those of
	// the extensions, out of every other use of marked.
	return instance as unknown as typeof marked;
}

// The serializer writes every &, < and > as an entity, for parsers that read
// HTML, and escapes every _. HTML is read as text here, so only an & that would
// read as an entity needs one, and an _ inside a word never starts emphasis, so
// "R&D" and "snake_case" stay as typed in the stored Markdown. The original
// still decides whether the text is code, which is written as is.
type TextEncoder = (
	this: unknown,
	text: string,
	node: JSONContent,
	parent?: JSONContent,
) => string;
const managerPrototype = MarkdownManager.prototype as unknown as {
	encodeTextForMarkdown: TextEncoder;
};
const encodeText = managerPrototype.encodeTextForMarkdown;
managerPrototype.encodeTextForMarkdown = function (text, node, parent) {
	if (encodeText.call(this, "&", node, parent) === "&") return text;
	return text
		.replace(/&(?=#\d{1,7};|#x[\da-f]{1,6};|(?:lt|gt|quot|amp);)/gi, "&amp;")
		.replace(/[\\`*[\]~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\$&");
};

const linkedText = (text: string, href: string): JSONContent => ({
	type: "text",
	text,
	marks: [{ type: "link", attrs: { href } }],
});

// The page's CSP only loads images from its own origin, so an image from
// anywhere else becomes a link to it. While uploading, an image shows its local
// blob: preview, and a file that isn't an image shows its name.
const AttachmentImage = Image.extend({
	addAttributes() {
		return {
			...this.parent?.(),
			uploadId: { default: null, rendered: false, parseHTML: () => null },
		};
	},
	parseHTML() {
		return [{ tag: 'img[src^="/api/attachments/"]' }];
	},
	renderHTML({ node, HTMLAttributes }) {
		const { src, alt, uploadId } = node.attrs;
		if (uploadId) {
			return src
				? ["img", { src, alt, "data-uploading": "" }]
				: ["span", { "data-uploading": "" }, `Uploading ${alt}…`];
		}
		if (!isAttachmentUrl(src ?? "")) return ["span", {}, alt ?? ""];
		return ["img", { ...HTMLAttributes, loading: "lazy" }];
	},
	parseMarkdown: (token, helpers) => {
		const href: string = token.href ?? "";
		const alt: string = token.text ?? "";
		if (isAttachmentUrl(href)) {
			return helpers.createNode("image", {
				src: href,
				alt,
				title: token.title ?? null,
			});
		}
		if (isSafeHref(href)) return linkedText(alt || href, href);
		return alt ? { type: "text", text: alt } : [];
	},
	renderMarkdown: (node) => {
		const { src, alt, title, uploadId } = node.attrs ?? {};
		if (uploadId || !src) return "";
		const label = (alt ?? "").replace(/[[\]\\\n]/g, "");
		return title
			? `![${label}](${src} "${title.replace(/"/g, "")}")`
			: `![${label}](${src})`;
	},
}).configure({ inline: true });

// Paragraph lifts an image that stands alone out of its paragraph, for editors
// where images are blocks. Images are inline here, as in Markdown, so it stays.
const ImageParagraph = Paragraph.extend({
	parseMarkdown(token, helpers) {
		const tokens = token.tokens ?? [];
		if (tokens.length === 1 && tokens[0]?.type === "image") {
			return helpers.createNode(
				"paragraph",
				undefined,
				helpers.parseInline(tokens),
			);
		}
		return this.parent?.(token, helpers) ?? [];
	},
});

// Link reads any href from Markdown and only blanks a bad one when rendering,
// so without this it would be written back on save.
const SafeLink = Link.extend({
	// A work item key copied from a read-only view arrives as its decorated <a>.
	// It's pasted as the plain key, so the stored Markdown stays plain too.
	parseHTML() {
		return [
			{ tag: "a[data-work-item-key]", skip: true },
			...(this.parent?.() ?? []),
		];
	},
	parseMarkdown: (token, helpers) => {
		const content = helpers.parseInline(token.tokens ?? []);
		return isSafeHref(token.href)
			? helpers.applyMark("link", content, {
					href: token.href,
					title: token.title || null,
				})
			: content;
	},
});

// Descriptions are read with single newlines as line breaks, so a break is
// written back as one, and plain-text descriptions keep their exact text.
// A heading ends at a newline, so a break inside one is written as a space.
const LineBreak = HardBreak.extend({
	renderMarkdown: (_node, _helpers, context) =>
		context.parentType === "heading" ? " " : "\n",
});

// Table writes a blank line before and after itself on top of the one between
// blocks.
const MarkdownTable = Table.extend({
	renderMarkdown(node, helpers, context) {
		return this.parent?.(node, helpers, context).trim() ?? "";
	},
});

// A read-only description can't be ticked, so its checkboxes say so.
const ReadOnlyAwareTaskItem = TaskItem.extend({
	addNodeView() {
		const create = this.parent?.();
		if (!create) return null;
		return (props) => {
			const view = create(props);
			const checkbox =
				view.dom instanceof HTMLElement && view.dom.querySelector("input");
			if (checkbox) checkbox.disabled = !props.editor.isEditable;
			return view;
		};
	},
});

// A mention is stored as @[Display name](user:<id>). The API reads the id, so
// renaming someone never breaks a mention. Keep in sync with
// apps/api/src/lib/mentions.ts.
const MENTION = /^@\[([^\]\n]{1,80})\]\(user:([a-z0-9]{8,64})\)/;

// The name typed in a mention is never shown, since anyone can write
// "@[Admin](user:<someone else>)". A mention shows the current name of the
// project member its id belongs to, and any other id reads as plain text.
export type MentionLookup = (
	id: string,
) => { name: string; self: boolean } | undefined;

const Mention = Node.create<{ lookup: MentionLookup }>({
	name: "mention",
	group: "inline",
	inline: true,
	atom: true,
	selectable: false,
	addOptions: () => ({ lookup: () => undefined }),
	addAttributes: () => ({
		id: { default: null },
		label: { default: "" },
	}),
	parseHTML: () => [
		{
			tag: "span[data-mention]",
			getAttrs: (element) => ({
				id: element.dataset.mention,
				label: element.dataset.label ?? "",
			}),
		},
	],
	renderHTML({ node }) {
		const { id, label } = node.attrs;
		const member = this.options.lookup(id);
		if (!member) return ["span", {}, `@${label}`];
		return [
			"span",
			{
				"data-mention": id,
				"data-label": label,
				"data-self": member.self ? "" : undefined,
			},
			`@${member.name}`,
		];
	},
	renderText: ({ node }) => `@${node.attrs.label}`,
	markdownTokenizer: {
		name: "mention",
		level: "inline",
		start: (src) => src.indexOf("@["),
		tokenize: (src) => {
			const match = MENTION.exec(src);
			if (!match) return undefined;
			return { type: "mention", raw: match[0], label: match[1], id: match[2] };
		},
	},
	parseMarkdown: (token, helpers) =>
		helpers.createNode("mention", { id: token.id, label: token.label }),
	renderMarkdown: (node) => {
		const label = String(node.attrs?.label ?? "").replace(/[[\]\n]/g, "");
		return `@[${label}](user:${node.attrs?.id})`;
	},
});

// A project id, then the item's number. The number is bounded so that a long run
// of digits can't push the whole lookup over the API's limit on a key's length.
const WORK_ITEM_KEY =
	/(?<![\p{L}\p{N}_/-])[\p{L}\p{N}]{2,5}-[0-9]{1,15}(?![\p{L}\p{N}_]|-[\p{L}\p{N}_])/gu;

const MARKS_WITHOUT_KEY_LINKS = ["code", "link"];

// Looks at a whole text block at once, so the characters around a key count even
// when formatting splits them into separate text nodes.
export function findWorkItemKeys(doc: ProseMirrorNode) {
	const found: { key: string; from: number; to: number }[] = [];
	const marks = MARKS_WITHOUT_KEY_LINKS.flatMap(
		(name) => doc.type.schema.marks[name] ?? [],
	);
	doc.descendants((block, blockPos) => {
		if (!block.isTextblock) return true;
		if (block.type.spec.code) return false;
		// Each inline leaf, like a mention, takes up one position and one character.
		const text = block.textBetween(0, block.content.size, undefined, "\ufffc");
		for (const match of text.matchAll(WORK_ITEM_KEY)) {
			const from = blockPos + 1 + match.index;
			const to = from + match[0].length;
			if (!marks.some((mark) => doc.rangeHasMark(from, to, mark))) {
				found.push({ key: match[0], from, to });
			}
		}
		return false;
	});
	return found;
}

const workItemKeysPlugin = new PluginKey<DecorationSet>("workItemKeys");

export function refreshWorkItemKeyLinks(view: EditorView) {
	view.dispatch(view.state.tr.setMeta(workItemKeysPlugin, true));
}

// Links exist only as decorations, so the document and its Markdown never change.
export const WorkItemKeys = Extension.create<{
	lookup: (key: string) => WorkItemKeyLink | undefined;
	onKeys: (keys: string[]) => void;
	navigate: (href: string) => void;
}>({
	name: "workItemKeys",
	addOptions: () => ({
		lookup: () => undefined,
		onKeys: () => {},
		navigate: () => {},
	}),
	addProseMirrorPlugins() {
		const { lookup, onKeys, navigate } = this.options;

		const decorate = (doc: ProseMirrorNode) =>
			DecorationSet.create(
				doc,
				findWorkItemKeys(doc).flatMap(({ key, from, to }) => {
					const link = lookup(key);
					if (!link) return [];
					const workspace = encodeURIComponent(link.workspaceId);
					return Decoration.inline(from, to, {
						nodeName: "a",
						href: `/${workspace}/browse/${encodeURIComponent(key)}`,
						title: `${link.title} (${link.stateName})`,
						"data-work-item-key": key,
						style: `--state-color: ${link.stateColor}`,
					});
				}),
			);

		let reported = "";
		const report = (doc: ProseMirrorNode) => {
			const keys = [
				...new Set(findWorkItemKeys(doc).map(({ key }) => key)),
			].sort();
			const joined = keys.join(" ");
			if (joined === reported) return;
			reported = joined;
			onKeys(keys);
		};

		return [
			new Plugin<DecorationSet>({
				key: workItemKeysPlugin,
				state: {
					init: (_, { doc }) => decorate(doc),
					apply: (tr, decorations) =>
						tr.docChanged || tr.getMeta(workItemKeysPlugin)
							? decorate(tr.doc)
							: decorations,
				},
				props: {
					decorations: (state) => workItemKeysPlugin.getState(state),
					handleDOMEvents: {
						click: (view, event) => {
							const modified =
								event.metaKey ||
								event.ctrlKey ||
								event.shiftKey ||
								event.altKey;
							if (view.editable || modified || event.button !== 0) return false;
							const { target } = event;
							const href =
								target instanceof Element
									? target
											.closest("a[data-work-item-key]")
											?.getAttribute("href")
									: null;
							if (!href) return false;
							event.preventDefault();
							navigate(href);
							return true;
						},
					},
				},
				view: (view) => {
					report(view.state.doc);
					return {
						update: (view, previous) => {
							if (view.state.doc !== previous.doc) report(view.state.doc);
						},
					};
				},
			}),
		];
	},
});

// Without `markdown`, the editor neither reads nor writes Markdown itself, and
// skips making its own parser: its content comes from parseMarkdown.
export function richTextExtensions({
	placeholder,
	mentionLookup,
	markdown = true,
}: {
	placeholder?: string;
	mentionLookup?: MentionLookup;
	markdown?: boolean;
} = {}): AnyExtension[] {
	return [
		StarterKit.configure({
			heading: { levels: [1, 2, 3] },
			hardBreak: false,
			link: false,
			paragraph: false,
		}),
		ImageParagraph,
		SafeLink.configure({
			openOnClick: false,
			defaultProtocol: "https",
			isAllowedUri: (url) => isSafeHref(url),
			HTMLAttributes: { target: "_blank", rel: "noreferrer noopener" },
		}),
		LineBreak,
		TaskList,
		ReadOnlyAwareTaskItem.configure({
			nested: true,
			a11y: { checkboxLabel: (_, checked) => (checked ? "Done" : "Not done") },
		}),
		MarkdownTable.configure({ resizable: false }),
		TableRow,
		TableHeader,
		TableCell,
		AttachmentImage,
		Mention.configure(mentionLookup ? { lookup: mentionLookup } : {}),
		Placeholder.configure({ placeholder: placeholder ?? "" }),
		...(markdown ? [Markdown.configure({ marked: htmlAsTextMarked() })] : []),
	];
}

// Reads and writes Markdown the way the editor does, without one.
export const markdownManager = () =>
	new MarkdownManager({
		extensions: richTextExtensions(),
		marked: htmlAsTextMarked(),
	});

let reader: MarkdownManager | undefined;

// The editor's starting content, read ahead so the editor gets a document. Given
// Markdown, Tiptap swaps it for the document it reads, and then finds its
// options changed on every render.
export function parseMarkdown(markdown: string): JSONContent | string {
	reader ??= markdownManager();
	const doc = reader.parse(markdown);
	return doc.content?.length ? doc : "";
}
