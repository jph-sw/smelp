export type comment = {
	id: string;
	issueId: string;
	authorId: string | null;
	body: string;
	createdAt: number;
	editedAt: number | null;
	/** The earlier comment on the same item this one answers. */
	replyToId: string | null;
	/** The automation rule that added it, by its name then. Such a comment has no author. */
	automationRuleName: string | null;
};
