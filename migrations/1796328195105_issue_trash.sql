-- A deleted work item goes to its project's trash first: it keeps its comments,
-- links and files, and anyone who can edit the project can restore it. Items
-- left in the trash for 30 days are deleted for good.
ALTER TABLE issue ADD COLUMN deletedAt INTEGER;
ALTER TABLE issue ADD COLUMN deletedBy TEXT REFERENCES auth_user(id) ON DELETE SET NULL;

-- The trash lists a project's deleted items, newest first, and the purge looks
-- for the oldest.
CREATE INDEX issue_trash ON issue (projectId, deletedAt) WHERE deletedAt IS NOT NULL;
CREATE INDEX issue_deletedAt ON issue (deletedAt) WHERE deletedAt IS NOT NULL;
