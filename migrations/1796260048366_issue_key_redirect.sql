-- A work item moved to another project gets a new key. Its old keys stay here,
-- so links, bookmarks and keys written in text still find it. The old project's
-- counter has passed the old number, so no new item can take that key.
CREATE TABLE issue_key_redirect (
    oldId TEXT NOT NULL PRIMARY KEY,
    issueId TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    movedAt INTEGER NOT NULL
) STRICT;

CREATE INDEX issue_key_redirect_issue ON issue_key_redirect (issueId);
