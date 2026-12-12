import {
	Delete02Icon,
	Link01Icon,
	MessageCircleReplyIcon,
	PencilEdit01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ProjectMember, tables } from "@smelp/db";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { commentExcerpt } from "#/lib/comment-excerpt";
import { updateComment } from "#/lib/data/issue";
import { toastError } from "#/lib/errors";
import type { ReactionEmoji } from "#/lib/reactions";
import { formatDate, formatRelativeTime, initials } from "#/lib/utils";
import { copyToClipboard } from "../copy-link";
import { RichTextEditor } from "../rich-text/rich-text-editor";
import { RichTextView } from "../rich-text/rich-text-view";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "../ui/alert-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { Button } from "../ui/button";
import { CommentAttachments } from "./attachments";
import {
	type CommentReaction,
	ReactionPicker,
	ReactionPills,
} from "./comment-reactions";

export const composerBox =
	"rounded-md border border-input bg-background px-3 py-2 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 [&_.rich-text]:min-h-16";

export const commentElementId = (commentId: string) => `comment-${commentId}`;

export function Timestamp({ time }: { time: number }) {
	return (
		<time
			className="shrink-0 text-xs text-muted-foreground"
			title={formatDate(time)}
		>
			{formatRelativeTime(time)}
		</time>
	);
}

export type RepliedComment = Pick<
	tables["comment"],
	"id" | "body" | "authorId"
> & { authorName: string | null };

// The comment a reply answers, quoted on one line. It can be pages away, so the
// quote links to it the way a shared link to a comment does.
function ReplyQuote({
	comment,
	members,
}: {
	comment: RepliedComment;
	members: ProjectMember[];
}) {
	const names = new Map(
		members.map((member) => [member.userId, member.displayName]),
	);
	const author = comment.authorName ?? "a former member";
	return (
		<Link
			from="/$id/browse/$issueId"
			to="."
			search={{ comment: comment.id }}
			// A link to the comment already in the URL still reveals it again.
			state={(state) => ({ ...state, openedAt: Date.now() })}
			replace
			className="mt-1 mb-1.5 flex min-w-0 gap-1.5 rounded-sm border-l-2 pl-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
		>
			<span className="shrink-0">
				Replying to <span className="font-medium">{author}</span>
			</span>
			<span className="truncate">{commentExcerpt(comment.body, names)}</span>
		</Link>
	);
}

function DeleteCommentButton({
	onDelete,
}: {
	onDelete: () => Promise<unknown>;
}) {
	return (
		<AlertDialog pendingAnnouncement="Deleting comment">
			<AlertDialogTrigger
				aria-label="Delete comment"
				render={<Button variant="ghost" size="icon-sm" />}
			>
				<HugeiconsIcon icon={Delete02Icon} />
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete this comment?</AlertDialogTitle>
					<AlertDialogDescription>
						This action cannot be undone.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						// onError already reports the failure.
						action={() => onDelete().catch(() => {})}
					>
						Delete comment
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

export function CommentItem({
	comment,
	issueId,
	userId,
	canWrite,
	canManage,
	canEdit,
	canDelete,
	currentUserId,
	members,
	canReact,
	repliedTo,
	onReply,
	onDelete,
	onEdited,
	onToggleReaction,
	isTarget,
	highlightKey,
	onHighlightEnd,
}: {
	issueId: string;
	userId: string | undefined;
	canWrite: boolean;
	canManage: boolean;
	comment: tables["comment"] & {
		authorName: string | null;
		authorImage: string | null;
		reactions: CommentReaction[];
	};
	canEdit: boolean;
	canDelete: boolean;
	currentUserId: string | undefined;
	members: ProjectMember[];
	canReact: boolean;
	/** The earlier comment this one answers, when it's still there. */
	repliedTo: RepliedComment | undefined;
	/** Missing when the viewer can't comment. */
	onReply: (() => void) | undefined;
	onToggleReaction: (emoji: ReactionEmoji, reacted: boolean) => void;
	onDelete: () => Promise<unknown>;
	onEdited: () => Promise<void>;
	isTarget: boolean;
	/** Changes with each arrival, so the highlight plays again. */
	highlightKey: string | null;
	onHighlightEnd: () => void;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(comment.body);

	const { mutate: saveComment, isPending: isSaving } = useMutation({
		mutationFn: updateComment,
		onSuccess: async () => {
			await onEdited();
			setEditing(false);
		},
		onError: (e) => toastError(e),
	});

	const startEditing = () => {
		setDraft(comment.body);
		setEditing(true);
	};
	const cancel = () => setEditing(false);
	const canSave =
		!isSaving && draft.trim() !== "" && draft.trim() !== comment.body;
	const save = () => {
		if (canSave) saveComment({ commentId: comment.id, body: draft });
	};

	return (
		<li
			id={commentElementId(comment.id)}
			tabIndex={isTarget ? -1 : undefined}
			className="flex scroll-mt-4 gap-3 outline-none"
		>
			<Avatar size="sm" className="mt-2">
				<AvatarImage src={comment.authorImage ?? undefined} alt="" />
				<AvatarFallback>{initials(comment.authorName)}</AvatarFallback>
			</Avatar>
			<div className="relative min-w-0 flex-1 rounded-lg border bg-card px-3 py-2">
				{highlightKey && (
					<span
						key={highlightKey}
						aria-hidden
						className="comment-highlight"
						onAnimationEnd={onHighlightEnd}
					/>
				)}
				<div className="flex min-h-7 items-center justify-between gap-3">
					<span className="text-xs font-medium [overflow-wrap:anywhere]">
						{comment.authorName ?? "Former member"}
					</span>
					<div className="flex items-center gap-0.5">
						<Timestamp time={comment.createdAt} />
						{comment.editedAt !== null && (
							<span
								className="shrink-0 text-xs text-muted-foreground"
								title={`Edited ${formatDate(comment.editedAt)}`}
							>
								· edited
							</span>
						)}
						{!editing && (
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Copy link to comment"
								onClick={() =>
									copyToClipboard(
										`${location.origin}${location.pathname}?comment=${encodeURIComponent(comment.id)}`,
										"Link copied.",
									)
								}
							>
								<HugeiconsIcon icon={Link01Icon} />
							</Button>
						)}
						{onReply && !editing && (
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Reply to comment"
								onClick={onReply}
							>
								<HugeiconsIcon icon={MessageCircleReplyIcon} />
							</Button>
						)}
						{canReact && !editing && (
							<ReactionPicker
								reactions={comment.reactions}
								onToggle={onToggleReaction}
							/>
						)}
						{canEdit && !editing && (
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Edit comment"
								onClick={startEditing}
							>
								<HugeiconsIcon icon={PencilEdit01Icon} />
							</Button>
						)}
						{canDelete && !editing && (
							<DeleteCommentButton onDelete={onDelete} />
						)}
					</div>
				</div>
				{repliedTo && <ReplyQuote comment={repliedTo} members={members} />}
				{editing ? (
					<form
						className="mt-1 space-y-2"
						onSubmit={(event) => {
							event.preventDefault();
							save();
						}}
					>
						<RichTextEditor
							value={comment.body}
							issueId={issueId}
							canUpload={canWrite}
							mentions={{ members, currentUserId }}
							aria-label="Edit comment"
							autoFocus
							className={composerBox}
							onChange={setDraft}
							onSubmit={save}
							onCancel={cancel}
						/>
						<div className="flex gap-2">
							<Button type="submit" size="sm" disabled={!canSave}>
								Save
							</Button>
							<Button type="button" size="sm" variant="ghost" onClick={cancel}>
								Cancel
							</Button>
						</div>
					</form>
				) : (
					<RichTextView
						value={comment.body}
						mentions={{ members, currentUserId }}
						aria-label={`Comment by ${comment.authorName ?? "a former member"}`}
					/>
				)}
				<CommentAttachments
					issueId={issueId}
					commentId={comment.id}
					userId={userId}
					canWrite={canWrite}
					canManage={canManage}
					canAttach={editing && canWrite && comment.authorId === userId}
				/>
				{!editing && (
					<ReactionPills
						reactions={comment.reactions}
						canReact={canReact}
						onToggle={onToggleReaction}
					/>
				)}
			</div>
		</li>
	);
}
